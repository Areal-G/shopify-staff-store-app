import { readdirSync } from 'node:fs';
import path from 'node:path';
import { Prisma } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDemoDatabase, migrationsInOrder, type DemoDatabase } from '../../app/services/demo-database.server';

const SHOP = 'fernhill-supply.myshopify.com';

describe('the public demo database (PGlite)', () => {
  let db: DemoDatabase;

  beforeAll(async () => {
    db = createDemoDatabase();
    await db.migrate();
  }, 60_000);

  afterAll(async () => {
    await db.close();
  });

  it('carries every migration, oldest first', () => {
    const folders = readdirSync(path.join(import.meta.dirname, '../../prisma/migrations'))
      .filter((name) => !name.endsWith('.toml'))
      .sort();
    expect(migrationsInOrder().map((migration) => migration.name)).toEqual(folders);
  });

  it('builds a table for every model, and migrating again changes nothing', async () => {
    await db.migrate();
    const tables = await db.client.$queryRaw<{ name: string }[]>`
      SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public'`;
    expect(tables.map((table) => table.name).sort()).toEqual(
      Prisma.dmmf.datamodel.models.map((model) => model.name).sort(),
    );
  });

  it('gives new rows counted ids, in transactions too, and starts counting again after a clear', async () => {
    await db.client.shop.create({ data: { domain: SHOP, name: 'Fernhill Supply Co.' } });
    const group = await db.client.group.create({
      data: { shopDomain: SHOP, name: 'Staff', customerTag: 'staff' },
    });
    const inTransaction = await db.client.$transaction((tx) =>
      tx.accessRule.create({ data: { shopDomain: SHOP, name: 'Uniforms', collections: [] } }),
    );
    await db.client.auditEvent.createMany({
      data: [
        { shopDomain: SHOP, actor: 'admin:demo', action: 'a', subjectType: 'x', summary: 'one' },
        { shopDomain: SHOP, actor: 'admin:demo', action: 'b', subjectType: 'x', summary: 'two' },
      ],
    });
    const events = await db.client.auditEvent.findMany({ orderBy: { id: 'asc' } });
    expect([group.id, inTransaction.id, ...events.map((event) => event.id)]).toEqual([
      'cdemo00000000000000000001',
      'cdemo00000000000000000002',
      'cdemo00000000000000000003',
      'cdemo00000000000000000004',
    ]);

    await db.clear();
    expect(await db.client.shop.count()).toBe(0);
    expect(await db.client.group.count()).toBe(0);
    await db.client.shop.create({ data: { domain: SHOP, name: 'Fernhill Supply Co.' } });
    const again = await db.client.group.create({ data: { shopDomain: SHOP, name: 'Staff', customerTag: 'staff' } });
    expect(again.id).toBe(group.id);
  });

  it('keeps an id the caller chose', async () => {
    const row = await db.client.dataRequest.create({
      data: { id: 'chosen-id', shopDomain: SHOP, requestId: 'r1', customerId: null, payload: {} },
    });
    expect(row.id).toBe('chosen-id');
  });
});
