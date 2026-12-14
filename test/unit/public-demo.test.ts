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
});
