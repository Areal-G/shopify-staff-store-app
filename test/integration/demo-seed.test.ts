import { describe, expect, it, vi } from 'vitest';
import { readFunctionConfig } from '../../shared/function-config';
import { demoAdminApi, DEMO_SHOP_DOMAIN } from '../../app/services/demo.server';
import { seedDemoData } from '../../app/services/demo-seed.server';
import { action as demoReset } from '../../app/routes/app.demo.reset';
import { resetDatabase, prisma } from '../support/db';
import { createAdminClient } from '../../app/services/admin-client.server';
import { balanceFor, undoManualEntry } from '../../app/services/allowances.server';
import { auditLogView } from '../../app/services/audit-log.server';
import { bulkMessage, employeeDirectory, moveToGroup } from '../../app/services/employee-directory.server';
import { exportAllData } from '../../app/services/data-export.server';
import { buildPreview } from '../../app/services/preview.server';
import { overviewPage } from '../../app/services/overview-page.server';
import { attentionItems, groupUsage, periodInfo, spendingByMonth } from '../../app/services/overview.server';

describe('demo data', () => {
  it('seeds a consistent shop: database and Admin API agree, with the numbers on the boards', async () => {
    const now = new Date('2026-12-14T17:00:00Z');
    vi.setSystemTime(now);
    await resetDatabase();
    await seedDemoData('seeded', now);
    const shop = await prisma.shop.findUniqueOrThrow({ where: { domain: DEMO_SHOP_DOMAIN } });
    expect(shop).toMatchObject({
      validationEnabled: true,
      enforcementMode: 'BLOCK',
      name: 'Fernhill Supply Co.',
      currency: 'USD',
      timezone: 'America/New_York',
    });
    expect(await prisma.group.count()).toBe(3);
    expect(await prisma.accessRule.count()).toBe(4);
    expect(await prisma.employee.count({ where: { status: 'ACTIVE' } })).toBe(16);

    const usage = await groupUsage(shop, now);
    const byName = Object.fromEntries(usage.map((group) => [group.name, group]));
    expect(byName.Staff).toMatchObject({ people: 11, spentCents: 298600, totalCents: 565000 });
    expect(byName.Managers).toMatchObject({ people: 2, spentCents: 41500, totalCents: 200000 });
    expect(byName['Trade gold']).toMatchObject({ people: 3, ordersCents: 186000, totalCents: null });

    const info = periodInfo(shop, 'QUARTER', now);
    const months = await spendingByMonth(shop, info.window, usage, now);
    expect(months.map((month) => month.label)).toEqual(['Oct', 'Nov', 'Dec']);
    expect(months.map((month) => month.values.map((value) => value.cents))).toEqual([
      [12000, 90500],
      [18000, 114000],
      [11500, 94100],
    ]);

    expect(await attentionItems(shop, now)).toMatchObject({ lowBalance: 3, noAccount: 2, unconfirmedCredit: 1 });

    const hana = await prisma.employee.findFirstOrThrow({
      where: { email: 'hana.kim@fernhill.example' },
      include: { group: true },
    });
    const balance = await balanceFor(shop, hana, now);
    expect(balance?.summary.remainingCents).toBe(17700);
    const orders = await prisma.ledgerEntry.findMany({
      where: { employeeId: hana.id, kind: 'SPEND' },
      orderBy: { createdAt: 'desc' },
    });
    expect(orders.map((order) => [order.orderName, order.itemCount])).toEqual([
      ['#5007', 2],
      ['#5006', 3],
    ]);

    const shopify = demoAdminApi();
    const config = readFunctionConfig(shopify.metafield(shop.validationId ?? '', 'config'));
    expect(config?.groups.map((group) => group.tag)).toEqual(['managers', 'staff', 'b2b-gold']);
    // Ben carries both tags and is in Managers; managers got their store credit.
    expect(shopify.customer('gid://shopify/Customer/7009')?.tags).toEqual(['managers', 'staff']);
    expect(shopify.storeCreditBalance('gid://shopify/Customer/7009')).toBe(100000);

    // Today's audit log, newest first, as on the Audit log board.
    const today = await prisma.auditEvent.findMany({
      where: { createdAt: { gte: new Date('2026-12-14T05:00:00Z') } },
      orderBy: { createdAt: 'desc' },
    });
    expect(today.map((event) => event.summary)).toEqual([
      'Issued $2,000.00 store credit to 2 people in Managers',
      'Topped up Hana Kim by $150.00: "Safety boots"',
      'Priya Shah joined Staff because their customer got the tag staff',
      'Order #5002 cancelled: $96.50 back to Ben Okafor',
    ]);
  });

  it('sums only the groups on the overview’s period in "Spent this quarter", and names the others', async () => {
    const now = new Date('2026-12-14T17:00:00Z');
    vi.setSystemTime(now);
    await resetDatabase();
    await seedDemoData('seeded', now);
    await prisma.group.updateMany({ where: { name: 'Managers' }, data: { period: 'MONTH' } });
    const shop = await prisma.shop.findUniqueOrThrow({ where: { domain: DEMO_SHOP_DOMAIN } });
    const page = await overviewPage(shop, true, now);
    if (page.kind !== 'overview') throw new Error('expected the overview');
    expect(page.period.this).toBe('this quarter');
    expect(page.stats).toMatchObject({ spentCents: 298600, totalCents: 565000, otherPeriodGroups: ['Managers'] });
  });

  it('lists people like the Employees page and moves them between groups with their tags', async () => {
    const now = new Date('2026-12-14T17:00:00Z');
    vi.setSystemTime(now);
    await resetDatabase();
    await seedDemoData('seeded', now);
    const shop = await prisma.shop.findUniqueOrThrow({ where: { domain: DEMO_SHOP_DOMAIN } });

    const all = await employeeDirectory(shop, {});
    expect(all.counts).toMatchObject({ all: 16, low: 3, noaccount: 2, removed: 1 });
    expect(all.rows).toHaveLength(8);
    expect(all.rows.slice(0, 3).map((row) => row.name)).toEqual(['Ana Silva', 'Tom Becker', 'Lucia Fernandez']);
    expect((await employeeDirectory(shop, { tab: 'low' })).rows.map((row) => row.flag)).toEqual(['low', 'low', 'low']);
    expect((await employeeDirectory(shop, { search: 'hana' })).rows.map((row) => row.email)).toEqual([
      'hana.kim@fernhill.example',
    ]);

    const shopify = demoAdminApi();
    const admin = createAdminClient(shopify.transport);
    const ana = await prisma.employee.findFirstOrThrow({ where: { email: 'ana.silva@fernhill.example' } });
    const managers = await prisma.group.findFirstOrThrow({ where: { customerTag: 'managers' } });
    expect(await moveToGroup(shop, admin, 'Mia Ortiz', [ana.id], managers.id)).toEqual({
      done: 1,
      skipped: 0,
      failed: [],
    });
    expect(shopify.customer(ana.customerId ?? '')?.tags).toEqual(['managers']);
    expect(await prisma.employee.findUniqueOrThrow({ where: { id: ana.id } })).toMatchObject({
      groupId: managers.id,
      tags: ['managers'],
    });
    const moved = await prisma.auditEvent.findFirstOrThrow({ where: { action: 'employee.moved' } });
    expect(moved.summary).toBe('Moved Ana Silva from Staff to Managers');
  });

  it('takes every other group tag off when moving someone, so checkout applies the group they moved to', async () => {
    const now = new Date('2026-12-14T17:00:00Z');
    vi.setSystemTime(now);
    await resetDatabase();
    await seedDemoData('seeded', now);
    const shop = await prisma.shop.findUniqueOrThrow({ where: { domain: DEMO_SHOP_DOMAIN } });
    const shopify = demoAdminApi();
    const admin = createAdminClient(shopify.transport);
    // Ben carries managers and staff; Managers wins on priority. Moving him to Trade gold must drop both.
    const ben = await prisma.employee.findFirstOrThrow({ where: { email: 'ben.okafor@fernhill.example' } });
    const trade = await prisma.group.findFirstOrThrow({ where: { customerTag: 'b2b-gold' } });
    const ana = await prisma.employee.findFirstOrThrow({ where: { email: 'ana.silva@fernhill.example' } });
    shopify.failNext('http-500');
    const once = createAdminClient(shopify.transport, { maxAttempts: 1 });
    const result = await moveToGroup(shop, once, 'Mia Ortiz', [ana.id], trade.id);
    expect(result).toEqual({ done: 0, skipped: 0, failed: ['Ana Silva'] });
    expect(bulkMessage('Moved', result)).toBe(
      'Moved 0 people; Shopify refused Ana Silva, so they stay where they were',
    );

    expect(await moveToGroup(shop, admin, 'Mia Ortiz', [ben.id], trade.id)).toEqual({
      done: 1,
      skipped: 0,
      failed: [],
    });
    expect(shopify.customer(ben.customerId ?? '')?.tags).toEqual(['b2b-gold']);
    expect(await prisma.employee.findUniqueOrThrow({ where: { id: ben.id } })).toMatchObject({
      groupId: trade.id,
      tags: ['b2b-gold'],
      status: 'ACTIVE',
    });
  });

  it('previews a cart as checkout would see it, from the address', async () => {
    const now = new Date('2026-12-14T17:00:00Z');
    vi.setSystemTime(now);
    await resetDatabase();
    await seedDemoData('seeded', now);
    const shop = await prisma.shop.findUniqueOrThrow({ where: { domain: DEMO_SHOP_DOMAIN } });
    const admin = createAdminClient(demoAdminApi().transport);
    const staff = await prisma.group.findFirstOrThrow({ where: { customerTag: 'staff' } });
    const priya = await prisma.employee.findFirstOrThrow({ where: { email: 'priya.shah@mail.example' } });

    // From a group's page: someone in that group with a store account.
    const fromGroup = await buildPreview(shop, admin, true, new URLSearchParams(`group=${staff.id}&items=`));
    expect(fromGroup.shopper?.line).toMatch(/^Staff · /);
    expect(fromGroup.problems).toEqual([]);

    const opening = await buildPreview(shop, admin, true, new URLSearchParams(`who=${priya.id}`));
    expect(opening.cart.map((line) => [line.title, line.quantity])).toEqual([
      ['Chef jacket', 4],
      ['Coffee beans 5 kg', 1],
      ['Wool scarf', 1],
    ]);
    // In cart order, as the board lists them, and the money fix names the fixes it counts on.
    expect(opening.problems.map((problem) => problem.fix)).toEqual([
      'lower the quantity to 3',
      'remove it',
      'fixing 1 and 2 brings it to $165.00',
    ]);
    expect((await prisma.shop.findUniqueOrThrow({ where: { domain: shop.domain } })).previewTriedAt).not.toBeNull();

    const fixed = await buildPreview(shop, admin, true, new URLSearchParams(`who=${opening.who}&items=8001x3,8010x1`));
    expect(fixed.problems).toEqual([]);
    expect(fixed.subtotal).toBe('$165.00');

    // Past the first 300 people on the picker, a chosen shopper is still loaded, not treated as a guest.
    await prisma.employee.createMany({
      data: Array.from({ length: 300 }, (_, index) => ({
        shopDomain: shop.domain,
        email: `aaron${String(index)}@mail.example`,
        firstName: 'Aaron',
        lastName: String(index).padStart(3, '0'),
        groupId: staff.id,
      })),
    });
    const farDown = await buildPreview(shop, admin, true, new URLSearchParams(`who=${priya.id}&items=8001x4`));
    expect(farDown.shopper?.line).toMatch(/^Staff · /);
    expect(farDown.people.map((person) => person.id)).toContain(priya.id);

    const guest = await buildPreview(shop, admin, true, new URLSearchParams('who=guest&items=8001x1'));
    expect(guest.problems.map((problem) => problem.summary)).toEqual([
      'Chef jacket is only for Staff or Managers, and the shopper is not signed in.',
    ]);
  });

  it('previews a cart in each checkout mode, and without a balance for store credit groups', async () => {
    const now = new Date('2026-12-14T17:00:00Z');
    vi.setSystemTime(now);
    await resetDatabase();
    await seedDemoData('seeded', now);
    const admin = createAdminClient(demoAdminApi().transport);
    const priya = await prisma.employee.findFirstOrThrow({ where: { email: 'priya.shah@mail.example' } });
    const cart = new URLSearchParams(`who=${priya.id}&items=8001x4,8010x1`);
    const preview = async (data: { enforcementMode?: 'WARN' | 'BLOCK'; validationEnabled?: boolean }) =>
      buildPreview(await prisma.shop.update({ where: { domain: DEMO_SHOP_DOMAIN }, data }), admin, true, cart);

    const warn = await preview({ enforcementMode: 'WARN' });
    expect(warn.mode).toBe('WARN');
    const block = await preview({ enforcementMode: 'BLOCK' });
    expect(warn.problems).toEqual(block.problems);
    expect(block.problems.length).toBeGreaterThan(0);
    expect((await preview({ validationEnabled: false })).mode).toBe('OFF');

    const ama = await prisma.employee.findFirstOrThrow({ where: { email: 'ama.mensah@fernhill.example' } });
    const shop = await prisma.shop.update({ where: { domain: DEMO_SHOP_DOMAIN }, data: { validationEnabled: true } });
    const credit = await buildPreview(shop, admin, true, new URLSearchParams(`who=${ama.id}&items=8010x1`));
    expect(credit.leftAfter).toBeNull();
    expect(credit.cap).not.toBeNull();
  });

  it('groups the audit log by day and offers Undo only while a top-up can be undone', async () => {
    const now = new Date('2026-12-14T17:00:00Z');
    vi.setSystemTime(now);
    await resetDatabase();
    await seedDemoData('seeded', now);
    const shop = await prisma.shop.findUniqueOrThrow({ where: { domain: DEMO_SHOP_DOMAIN } });
    const admin = createAdminClient(demoAdminApi().transport);

    const view = await auditLogView(shop, new URLSearchParams('tab=balances'), now);
    expect(view.days[0]?.heading).toBe('Today · Dec 14');
    const topUp = view.days[0]?.events.find((event) => event.summary.startsWith('Topped up Hana Kim'));
    expect(topUp?.undoEntryId).toEqual(expect.any(String));
    const credit = view.days[0]?.events.find((event) => event.summary.startsWith('Issued'));
    expect(credit?.chip).toEqual({ tone: 'ok', text: 'Confirmed by your store' });

    await undoManualEntry(shop, admin, 'admin:demo', topUp?.undoEntryId ?? '');
    const after = await auditLogView(shop, new URLSearchParams('tab=balances'), now);
    const afterEvents = after.days.flatMap((day) => day.events);
    expect(afterEvents.find((event) => event.id === topUp?.id)?.undoEntryId).toBeNull();
    expect(afterEvents.map((event) => event.summary)).toContain('Undid the $150.00 top-up for Hana Kim');

    const stopped = await auditLogView(shop, new URLSearchParams('tab=store&range=all'), now);
    const lucia = stopped.days.flatMap((day) => day.events).find((event) => event.summary.includes('Lucia'));
    expect(lucia?.link?.label).toBe('Open in preview');
  });

  it('exports everything the app holds as CSV files in one ZIP', async () => {
    const now = new Date('2026-12-14T17:00:00Z');
    vi.setSystemTime(now);
    await resetDatabase();
    await seedDemoData('seeded', now);
    const shop = await prisma.shop.findUniqueOrThrow({ where: { domain: DEMO_SHOP_DOMAIN } });
    const zip = new TextDecoder().decode(await exportAllData(shop, now));
    for (const name of ['groups.csv', 'access-rules.csv', 'employees.csv', 'allowance-ledger.csv', 'audit-log.csv']) {
      expect(zip).toContain(name);
    }
    expect(zip).toContain('Staff,staff,');
    expect(zip).toContain('Hana Kim,hana.kim@fernhill.example,Staff,ACTIVE');
    expect(zip).toContain('Wholesale Packs');
  });

  it('has no reset route outside demo mode', async () => {
    process.env.DEMO_MODE = '0';
    try {
      const request = new Request('http://127.0.0.1/app/demo/reset', { method: 'POST', body: new FormData() });
      const thrown = await demoReset({ request, params: {}, context: {} } as Parameters<typeof demoReset>[0]).catch(
        (error: unknown) => error,
      );
      expect(thrown).toBeInstanceOf(Response);
      expect((thrown as Response).status).toBe(404);
    } finally {
      process.env.DEMO_MODE = '1';
    }
  });

  it('can start from an empty shop', async () => {
    await seedDemoData('empty');
    expect(await prisma.group.count()).toBe(0);
    expect(await prisma.shop.count({ where: { domain: DEMO_SHOP_DOMAIN } })).toBe(1);
  });
});
