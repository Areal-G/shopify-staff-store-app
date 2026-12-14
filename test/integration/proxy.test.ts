// The app proxy outside demo mode: Shopify signs every request it forwards, and the app answers only a
// correctly signed one, for the customer named in it.

import { createHmac } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { DEMO_SHOP_DOMAIN } from '../../app/services/demo.server';
import { seedDemoData } from '../../app/services/demo-seed.server';
import { loader as allowanceLoader } from '../../app/routes/proxy.allowance';
import { loader as accessLoader } from '../../app/routes/proxy.access';
import { prisma, resetDatabase } from '../support/db';

const NOW = new Date('2026-12-14T17:00:00Z');
/** Ana Silva, in the Staff group of the demo store. */
const ANA = '7001';
/** The same secret vitest.config.ts gives the app. */
const SECRET = 'test-webhook-secret';

/** Signs the query the way Shopify's app proxy does: HMAC-SHA256 over the sorted key=value pairs, joined. */
function signed(path: string, params: Record<string, string>): URLSearchParams {
  const query = new URLSearchParams({
    shop: DEMO_SHOP_DOMAIN,
    timestamp: String(Math.floor(Date.now() / 1000)),
    ...params,
  });
  const message = [...query.entries()]
    .map(([key, value]) => `${key}=${value}`)
    .sort()
    .join('');
  query.set('signature', createHmac('sha256', SECRET).update(message).digest('hex'));
  return query;
}

async function call(loader: typeof allowanceLoader, path: string, query: URLSearchParams) {
  const request = new Request(`https://app.example/proxy/${path}?${query.toString()}`);
  try {
    return await loader({ request, params: {}, context: {} } as Parameters<typeof allowanceLoader>[0]);
  } catch (thrown) {
    if (thrown instanceof Response) return thrown;
    throw thrown;
  }
}

beforeAll(async () => {
  vi.setSystemTime(NOW);
  await resetDatabase();
  await seedDemoData('seeded', NOW);
  await prisma.session.create({
    data: { id: `offline_${DEMO_SHOP_DOMAIN}`, shop: DEMO_SHOP_DOMAIN, state: '', accessToken: 'offline-token' },
  });
  process.env.DEMO_MODE = '0';
});

afterAll(() => {
  process.env.DEMO_MODE = '1';
});

describe('the app proxy', () => {
  it('answers a signed request for the signed-in customer, and nothing keeps a copy', async () => {
    const response = await call(allowanceLoader, 'allowance', signed('allowance', { logged_in_customer_id: ANA }));
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(await response.json()).toMatchObject({ show: true, group: 'Staff' });
  });

  it('refuses a request whose signature is off by one digit', async () => {
    const query = signed('allowance', { logged_in_customer_id: ANA });
    const signature = query.get('signature') ?? '';
    query.set('signature', `${signature.slice(0, -1)}${signature.endsWith('0') ? '1' : '0'}`);
    const response = await call(allowanceLoader, 'allowance', query);
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(await response.text()).not.toContain('left');
  });

  it('refuses a signed request whose customer id was changed afterwards', async () => {
    const query = signed('allowance', { logged_in_customer_id: '7099' });
    query.set('logged_in_customer_id', ANA);
    const response = await call(allowanceLoader, 'allowance', query);
    expect(response.status).toBeGreaterThanOrEqual(400);
  });

  it('asks for a product id on the product page check', async () => {
    const response = await call(accessLoader, 'access', signed('access', { logged_in_customer_id: ANA }));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'Send the product id as ?product=123' });
  });

  it('shows and hides nothing for a shop that uninstalled the app', async () => {
    await prisma.shop.update({ where: { domain: DEMO_SHOP_DOMAIN }, data: { uninstalledAt: NOW } });
    try {
      const allowance = await call(allowanceLoader, 'allowance', signed('allowance', { logged_in_customer_id: ANA }));
      expect(await allowance.json()).toEqual({ show: false });
      const access = await call(accessLoader, 'access', signed('access', { product: '8001' }));
      expect(await access.json()).toEqual({ hide: false, message: null });
    } finally {
      await prisma.shop.update({ where: { domain: DEMO_SHOP_DOMAIN }, data: { uninstalledAt: null } });
    }
  });

  it('goes by the tags the app holds, whatever tags the page sends', async () => {
    const outsider = signed('access', {
      product: '8001',
      collections: '4101',
      logged_in_customer_id: '7099',
      tags: 'staff',
    });
    expect(await (await call(accessLoader, 'access', outsider)).json()).toMatchObject({ hide: true });
    const staff = signed('access', { product: '8001', collections: '4101', logged_in_customer_id: ANA });
    expect(await (await call(accessLoader, 'access', staff)).json()).toEqual({ hide: false, message: null });
  });
});
