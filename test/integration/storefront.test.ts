// The theme blocks' data, read through the app proxy, on the demo store's seeded data.

import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { Shop } from '@prisma/client';
import { DEMO_SHOP_DOMAIN } from '../../app/services/demo.server';
import { seedDemoData } from '../../app/services/demo-seed.server';
import { bagCheck, productAccess, storefrontAllowance } from '../../app/services/storefront.server';
import { prisma, resetDatabase } from '../support/db';

const NOW = new Date('2026-12-14T17:00:00Z');
const CHEF_JACKET = {
  id: 'gid://shopify/Product/8001',
  title: 'Chef jacket',
  collectionIds: ['gid://shopify/Collection/4101'],
};

let shop: Shop;

async function customerOf(email: string): Promise<string> {
  const employee = await prisma.employee.findFirstOrThrow({ where: { email } });
  if (!employee.customerId) throw new Error(`${email} has no store account`);
  return employee.customerId;
}

beforeAll(async () => {
  vi.setSystemTime(NOW);
  await resetDatabase();
  await seedDemoData('seeded', NOW);
  shop = await prisma.shop.findUniqueOrThrow({ where: { domain: DEMO_SHOP_DOMAIN } });
});

describe('the account block', () => {
  it('shows a staff member their balance, limits, unlocked collections and latest history', async () => {
    const view = await storefrontAllowance(shop, await customerOf('hana.kim@fernhill.example'), NOW);
    expect(view).toMatchObject({
      show: true,
      group: 'Staff',
      period: 'this quarter',
      resets: 'Resets Jan 1, 2027',
      perks: [
        { kind: 'limit', text: 'Up to 3 of each item' },
        { kind: 'limit', text: 'Orders up to $300.00' },
        { kind: 'unlocked', text: 'Staff Uniforms unlocked' },
        { kind: 'unlocked', text: 'Samples unlocked' },
      ],
    });
    if (!view.show) throw new Error('expected the block to show');
    expect(view.balance?.left).toMatch(/^\$\d/);
    expect(view.history.length).toBeGreaterThan(0);
    expect(view.history.length).toBeLessThanOrEqual(5);
    expect(view.history[0]?.amount).toMatch(/^[+−]\$/);
  });

  it('never shows a store credit balance as low or over, even once it is spent', async () => {
    const ama = await prisma.employee.findFirstOrThrow({ where: { email: 'ama.mensah@fernhill.example' } });
    await prisma.ledgerEntry.create({
      data: {
        shopDomain: shop.domain,
        employeeId: ama.id,
        periodKey: '2026-Q4',
        kind: 'SPEND',
        amountCents: -150000,
        currency: 'USD',
        actor: 'test',
        idempotencyKey: 'spend:test-over-credit',
      },
    });
    const view = await storefrontAllowance(shop, await customerOf('ama.mensah@fernhill.example'), NOW);
    if (!view.show) throw new Error('expected the block to show');
    expect(view.balance).toMatchObject({ storeCredit: true, tone: 'ok', left: '$0.00' });
  });

  it('lists store credit in the history only once Shopify confirmed it', async () => {
    const ama = await prisma.employee.findFirstOrThrow({ where: { email: 'ama.mensah@fernhill.example' } });
    for (const [key, status] of [
      ['failed', 'FAILED'],
      ['unknown', 'UNKNOWN'],
      ['pending', 'PENDING'],
    ] as const) {
      await prisma.ledgerEntry.create({
        data: {
          shopDomain: shop.domain,
          employeeId: ama.id,
          periodKey: '2026-Q4',
          kind: 'TOP_UP',
          amountCents: 5000,
          currency: 'USD',
          note: `never confirmed (${key})`,
          actor: 'test',
          idempotencyKey: `manual:test-${key}`,
          storeCreditStatus: status,
        },
      });
    }
    const view = await storefrontAllowance(shop, await customerOf('ama.mensah@fernhill.example'), NOW);
    if (!view.show) throw new Error('expected the block to show');
    expect(view.history.map((line) => line.detail).join(' ')).not.toMatch(/never confirmed/);
    expect(view.history.some((line) => line.title === 'Store credit added')).toBe(true);
  });

  it('shows nothing to shoppers who are not staff, or when the store switched the block off', async () => {
    expect(await storefrontAllowance(shop, 'gid://shopify/Customer/1', NOW)).toEqual({ show: false });
    const hana = await customerOf('hana.kim@fernhill.example');
    expect(await storefrontAllowance({ ...shop, accountBlockEnabled: false }, hana, NOW)).toEqual({ show: false });
  });
});

describe('the bag block', () => {
  const balance = {
    left: '$177.00',
    leftCents: 17700,
    used: '$473.00',
    total: '$650.00',
    usedPercent: 73,
    tone: 'ok' as const,
    storeCredit: false,
  };

  it('takes the bag from what is left', () => {
    expect(bagCheck(balance, { totalCents: 16500, currency: 'USD' }, 'USD')).toEqual({
      paid: '$165.00',
      paidPercent: 93,
      leftAfter: '$12.00',
      overBy: null,
      paidByCard: null,
    });
  });

  it('never calls a store credit bag over: the rest is paid by card', () => {
    expect(bagCheck({ ...balance, storeCredit: true }, { totalCents: 20000, currency: 'USD' }, 'USD')).toEqual({
      paid: '$177.00',
      paidPercent: 100,
      leftAfter: '$0.00',
      overBy: null,
      paidByCard: '$23.00',
    });
  });

  it('says how far over a bag is, and stays out of bags in another currency', () => {
    expect(bagCheck(balance, { totalCents: 20000, currency: 'USD' }, 'USD')).toEqual({
      paid: '$177.00',
      paidPercent: 100,
      leftAfter: '$0.00',
      overBy: '$23.00',
      paidByCard: null,
    });
    expect(bagCheck(balance, { totalCents: 100, currency: 'EUR' }, 'USD')).toBeNull();
    expect(bagCheck(null, { totalCents: 100, currency: 'USD' }, 'USD')).toBeNull();
  });
});

describe('hiding Add to cart', () => {
  it('hides a "Hide Add to cart" product from shoppers outside the allowed groups, with the checkout message', async () => {
    expect(await productAccess(shop, CHEF_JACKET, null)).toEqual({
      hide: true,
      message: 'Sign in with an eligible account to buy Chef jacket.',
    });
    expect(await productAccess(shop, CHEF_JACKET, 'gid://shopify/Customer/1')).toEqual({
      hide: true,
      message: 'Chef jacket is not available on your account.',
    });
    expect(await productAccess(shop, CHEF_JACKET, await customerOf('ana.silva@fernhill.example'))).toEqual({
      hide: false,
      message: null,
    });
  });

  it('goes by the tags the app holds for the customer, not ones the page sends', async () => {
    const ana = await prisma.employee.findFirstOrThrow({ where: { email: 'ana.silva@fernhill.example' } });
    await prisma.employee.update({ where: { id: ana.id }, data: { tags: [] } });
    expect(await productAccess(shop, CHEF_JACKET, ana.customerId)).toMatchObject({ hide: true });
  });

  it('hides nothing while checkout rules are off', async () => {
    const off = await prisma.shop.update({ where: { domain: shop.domain }, data: { validationEnabled: false } });
    expect(await productAccess(off, CHEF_JACKET, null)).toEqual({ hide: false, message: null });
  });

  it('leaves rules set to block at checkout to checkout', async () => {
    const beans = {
      id: 'gid://shopify/Product/8009',
      title: 'Coffee beans',
      collectionIds: ['gid://shopify/Collection/4102'],
    };
    expect(await productAccess(shop, beans, null)).toEqual({ hide: false, message: null });
  });
});
