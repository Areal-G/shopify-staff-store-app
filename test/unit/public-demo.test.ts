// The public demo end to end inside one process: PGlite, the migrations, the seed and the gate, as a server started
// with DEMO_PUBLIC=true runs them. The modules are imported after the environment is set, as on a real start.
import { RouterContextProvider } from 'react-router';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.stubEnv('DEMO_PUBLIC', 'true');
vi.stubEnv('SHOPIFY_APP_URL', 'http://demo.example.test');
for (const name of ['DEMO_MODE', 'DATABASE_URL', 'SHOPIFY_API_KEY', 'SHOPIFY_API_SECRET']) vi.stubEnv(name, undefined);

const START = new Date('2026-11-18T15:00:00Z');
const MINUTE = 60_000;

const { default: prisma, demoDatabase } = await import('../../app/db.server');
const { publicDemoGate, publicDemoMiddleware, PUBLIC_DEMO_RESET_AFTER_MS } =
  await import('../../app/services/public-demo.server');
const { DEMO_SHOP_DOMAIN } = await import('../../app/services/demo.server');
const { PUBLIC_DEMO_LIMITS, publicDemoCreateLimit, publicDemoImportLimit } =
  await import('../../app/services/demo-limits.server');
const { OutboundRequestBlocked } = await import('../../app/services/outbound-guard.server');

/** Rows per table, to compare the data with a fresh seed. */
async function counts() {
  return {
    shops: await prisma.shop.count(),
    groups: await prisma.group.count(),
    rules: await prisma.accessRule.count(),
    employees: await prisma.employee.count(),
    ledger: await prisma.ledgerEntry.count(),
    audit: await prisma.auditEvent.count(),
    imports: await prisma.importBatch.count(),
    emails: await prisma.emailMessage.count(),
  };
}

describe('the public demo (DEMO_PUBLIC=true)', () => {
  let fresh: Awaited<ReturnType<typeof counts>>;
  let firstEmployeeId: string | undefined;

  beforeAll(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(START);
  });

  afterAll(async () => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    await demoDatabase?.close();
  });

  it('keeps its database in memory, apart from any Postgres', () => {
    expect(demoDatabase).toBeDefined();
    expect(prisma).toBe(demoDatabase?.client);
  });

  it('builds the tables and seeds the sample shop once for requests that arrive together', async () => {
    const leaves = await Promise.all(Array.from({ length: 8 }, () => publicDemoGate().enter()));
    for (const leave of leaves) leave();

    fresh = await counts();
    expect(fresh.shops).toBe(1);
    expect(fresh.groups).toBe(3);
    expect(fresh.rules).toBe(4);
    expect(fresh.employees).toBeGreaterThan(10);
    expect(fresh.ledger).toBeGreaterThan(0);
    // One seed: a second one would have started from an empty shop again and written its audit log twice.
    expect(await prisma.auditEvent.count({ where: { action: 'group.created' } })).toBe(3);
    const shop = await prisma.shop.findUnique({ where: { domain: DEMO_SHOP_DOMAIN } });
    expect(shop?.name).toBe('Fernhill Supply Co.');
    firstEmployeeId = (await prisma.employee.findFirst({ orderBy: { email: 'asc' } }))?.id;
    expect(firstEmployeeId).toMatch(/^cdemo\d{20}$/);
  }, 60_000);

  it('forgets a visitor’s changes after an hour and is back to the sample shop, with the same ids', async () => {
    await prisma.group.create({ data: { shopDomain: DEMO_SHOP_DOMAIN, name: 'Night shift', customerTag: 'night' } });
    await prisma.employee.deleteMany({ where: { email: { startsWith: 'a' } } });
    expect((await counts()).groups).toBe(4);

    vi.setSystemTime(new Date(START.getTime() + PUBLIC_DEMO_RESET_AFTER_MS - MINUTE));
    (await publicDemoGate().enter())();
    expect((await counts()).groups).toBe(4);

    vi.setSystemTime(new Date(START.getTime() + PUBLIC_DEMO_RESET_AFTER_MS + MINUTE));
    (await publicDemoGate().enter())();
    expect(await counts()).toEqual(fresh);
    expect(await prisma.group.findFirst({ where: { name: 'Night shift' } })).toBeNull();
    expect((await prisma.employee.findFirst({ orderBy: { email: 'asc' } }))?.id).toBe(firstEmployeeId);
  }, 60_000);

  it('starts from an empty shop, then the sample shop again, from the Settings buttons', async () => {
    await publicDemoGate().reset('empty');
    expect(await counts()).toMatchObject({ shops: 1, groups: 0, rules: 0, employees: 0 });
    await publicDemoGate().reset('seeded');
    expect(await counts()).toEqual(fresh);
  }, 60_000);

  it('lets each request through the gate once, counts posts as changes, and leaves when the response is ready', async () => {
    const gate = publicDemoGate();
    const context = new RouterContextProvider();
    let insideDuringRequest = -1;
    const url = new URL('http://demo.example.test/app/groups/new');
    const request = new Request(url, { method: 'POST' });
    const response = await publicDemoMiddleware(
      { request, url, pattern: '/app/groups/new', context, params: {} },
      () => {
        insideDuringRequest = gate.inside;
        return Promise.resolve(new Response('ok'));
      },
    );
    expect(response).toBeInstanceOf(Response);
    expect(insideDuringRequest).toBe(1);
    expect(gate.inside).toBe(0);
  });

  it('sends headers for a public site on every response, a redirect too, and allows no frame', async () => {
    const url = new URL('http://demo.example.test/');
    const args = { request: new Request(url), url, pattern: '/', context: new RouterContextProvider(), params: {} };
    for (const made of [() => new Response('page'), () => Response.redirect('http://demo.example.test/app', 302)]) {
      const response = (await publicDemoMiddleware(args, () => Promise.resolve(made()))) as Response;
      expect(response.headers.get('Content-Security-Policy')).toContain("frame-ancestors 'none'");
      expect(response.headers.get('X-Frame-Options')).toBe('DENY');
      expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
    }
  });

  it('makes no request outside the app', async () => {
    await expect(fetch('https://fernhill-supply.myshopify.com/admin/oauth/access_token')).rejects.toThrow(
      OutboundRequestBlocked,
    );
  });

  it('caps groups, rules, employees and import rows, so one visitor cannot fill the memory', async () => {
    expect(await publicDemoCreateLimit('group', DEMO_SHOP_DOMAIN)).toBeNull();
    await prisma.group.createMany({
      data: Array.from({ length: PUBLIC_DEMO_LIMITS.groups - fresh.groups }, (_, i) => ({
        shopDomain: DEMO_SHOP_DOMAIN,
        name: `Team ${String(i)}`,
        customerTag: `team-${String(i)}`,
      })),
    });
    expect(await publicDemoCreateLimit('group', DEMO_SHOP_DOMAIN)).toBe(
      'This shop keeps at most 20 groups. Delete one first, or reset the sample data in Settings.',
    );
    expect(await publicDemoCreateLimit('rule', DEMO_SHOP_DOMAIN)).toBeNull();

    const people = (count: number) =>
      Array.from({ length: count }, (_, i) => ({ email: `person${String(i)}@mail.example` }));
    expect(await publicDemoImportLimit(DEMO_SHOP_DOMAIN, 200, people(200))).toBeNull();
    expect(await publicDemoImportLimit(DEMO_SHOP_DOMAIN, 201, people(201))).toBe(
      'This shop imports at most 200 rows at a time; this file has 201.',
    );
    await prisma.employee.createMany({
      data: people(PUBLIC_DEMO_LIMITS.employees - fresh.employees - 1).map((person) => ({
        shopDomain: DEMO_SHOP_DOMAIN,
        ...person,
      })),
    });
    // One more new person fits; two do not, but people already in the store do not count again.
    expect(await publicDemoImportLimit(DEMO_SHOP_DOMAIN, 1, [{ email: 'new@mail.example' }])).toBeNull();
    expect(await publicDemoImportLimit(DEMO_SHOP_DOMAIN, 2, people(2))).toBeNull();
    expect(
      await publicDemoImportLimit(DEMO_SHOP_DOMAIN, 2, [{ email: 'a@mail.example' }, { email: 'b@mail.example' }]),
    ).toMatch(/^This shop keeps at most 500 employees and has 499\./);
    await publicDemoGate().reset();
  }, 60_000);
});
