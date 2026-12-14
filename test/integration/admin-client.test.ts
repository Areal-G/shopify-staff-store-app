/* eslint-disable @typescript-eslint/prefer-promise-reject-errors -- shopify-app-react-router rejects with a Response, and these tests do the same. */
import { describe, expect, it } from 'vitest';
import {
  AdminApiError,
  createAdminClient,
  shopifyTransport,
  throttleDelayMs,
  type AdminClientOptions,
} from '../../app/services/admin-client.server';
import {
  creditStoreCredit,
  debitStoreCredit,
  fetchCustomer,
  fetchShopInfo,
  searchProducts,
  setJsonMetafields,
} from '../../app/services/admin-operations.server';
import { MemoryAdminApi } from '../../app/services/memory-admin';

/** A clock that only moves when the client sleeps, so backoff is measured without waiting. */
function setup(options: { bucket?: number; restoreRate?: number } & AdminClientOptions = {}) {
  let now = 0;
  const sleeps: number[] = [];
  const retries: string[] = [];
  const shopify = new MemoryAdminApi(undefined, {
    maximumAvailable: options.bucket ?? 2000,
    restoreRate: options.restoreRate ?? 100,
    now: () => now,
  });
  const admin = createAdminClient(shopify.transport, {
    random: () => 0.5,
    sleep: (ms) => {
      sleeps.push(ms);
      now += ms;
      return Promise.resolve();
    },
    onRetry: ({ reason }) => retries.push(reason),
    ...options,
  });
  return { shopify, admin, sleeps, retries, elapsed: () => now };
}

const ANA = 'gid://shopify/Customer/7001';

describe('Admin GraphQL client against the in-memory Admin API', () => {
  it('finds products by title words, or by id for the products already in a preview cart', async () => {
    const { admin } = setup();
    expect((await searchProducts(admin, 'sampler')).map((product) => product.title)).toEqual([
      'Spice sampler',
      'Tea sampler',
    ]);
    const byId = await searchProducts(admin, 'ignored', ['gid://shopify/Product/8005', 'gid://shopify/Product/8001']);
    expect(byId.map((product) => [product.title, product.priceCents])).toEqual([
      ['Chef jacket', 4500],
      ['Coffee beans 5 kg', 12000],
    ]);
  });

  it('answers queries', async () => {
    const { admin } = setup();
    expect(await fetchShopInfo(admin)).toMatchObject({ currencyCode: 'USD', ianaTimezone: 'America/New_York' });
    expect(await fetchCustomer(admin, ANA)).toMatchObject({ email: 'ana.silva@fernhill.example', tags: ['staff'] });
  });

  it('waits for Retry-After on HTTP 429, then succeeds', async () => {
    const { admin, shopify, sleeps, retries } = setup();
    shopify.failNext('http-429', 'http-429');
    await fetchShopInfo(admin);
    expect(retries).toEqual(['http-429', 'http-429']);
    expect(sleeps[0]).toBe(1000); // Retry-After: 1 beats the first backoff (375 ms)
    expect(shopify.state.calls).toEqual(['ShopInfo', 'ShopInfo', 'ShopInfo']);
  });

  it('waits for the cost bucket to refill on THROTTLED', async () => {
    const { admin, shopify, sleeps, retries } = setup({ baseDelayMs: 50 });
    shopify.drainBucket();
    await fetchCustomer(admin, ANA);
    expect(retries).toEqual(['throttled']);
    // CustomerById costs 2 points at 100 points/second: 20 ms, but never less than the backoff (37 ms here).
    expect(sleeps).toEqual([38]);
  });

  it('computes the THROTTLED wait from the cost extension', () => {
    const body = {
      extensions: {
        cost: {
          requestedQueryCost: 252,
          throttleStatus: { maximumAvailable: 2000, currentlyAvailable: 2, restoreRate: 100 },
        },
      },
    };
    expect(throttleDelayMs(body)).toBe(2500);
    expect(throttleDelayMs({})).toBeNull();
  });

  it('spreads a burst of 300 lookups over the bucket instead of failing', async () => {
    const { admin, elapsed, retries } = setup({ bucket: 100, restoreRate: 50, baseDelayMs: 20 });
    for (let i = 0; i < 300; i++) await fetchCustomer(admin, ANA);
    // 600 points through a 100-point bucket at 50 points/s: about 10 s of waiting, done in throttled steps.
    expect(retries.length).toBeGreaterThan(0);
    expect(retries.every((reason) => reason === 'throttled')).toBe(true);
    expect(elapsed()).toBeGreaterThanOrEqual(9_000);
    expect(elapsed()).toBeLessThan(20_000);
  });

  it('retries 5xx and dropped connections with exponential backoff for safe calls', async () => {
    const { admin, shopify, sleeps, retries } = setup({ baseDelayMs: 100 });
    shopify.failNext('http-500', 'network', 'http-500');
    await fetchShopInfo(admin);
    expect(retries).toEqual(['http-500', 'network', 'http-500']);
    expect(sleeps).toEqual([75, 150, 300]); // 100·2^n with equal jitter at random()=0.5
  });

  it('gives up after the last attempt', async () => {
    const { admin, shopify } = setup({ maxAttempts: 3 });
    shopify.failNext('throttled', 'throttled', 'throttled');
    const error = await fetchShopInfo(admin).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AdminApiError);
    expect(error).toMatchObject({ kind: 'throttled', attempts: 3 });
  });

  it('never repeats a store credit call whose outcome is unknown', async () => {
    const { admin, shopify } = setup();
    shopify.failNext('http-500');
    const error = (await creditStoreCredit(admin, ANA, 5000, 'USD', null).catch(
      (caught: unknown) => caught,
    )) as AdminApiError;
    expect(error.kind).toBe('server');
    expect(error.outcomeUnknown).toBe(true);
    expect(shopify.state.calls).toEqual(['StoreCreditCredit']);
  });

  it('does retry a store credit call that Shopify throttled, because it never ran', async () => {
    const { admin, shopify } = setup();
    shopify.failNext('http-429', 'throttled');
    await creditStoreCredit(admin, ANA, 5000, 'USD', new Date('2027-01-01T05:00:00Z'));
    expect(shopify.storeCreditBalance(ANA)).toBe(5000);
    expect(shopify.state.calls).toHaveLength(3);
  });

  it('turns userErrors into an error the caller can show', async () => {
    const { admin } = setup();
    const error = (await debitStoreCredit(admin, ANA, 100, 'USD').catch((caught: unknown) => caught)) as AdminApiError;
    expect(error.kind).toBe('user');
    expect(error.message).toMatch(/sufficient funds/);
    expect(error.outcomeUnknown).toBe(false);
  });

  it('fails fast on a GraphQL error', async () => {
    const { admin, retries } = setup();
    await expect(admin.request('query Nope { shop { id } }')).rejects.toMatchObject({ kind: 'graphql' });
    expect(retries).toEqual([]);
  });

  it('sends metafields in batches of 25', async () => {
    const { admin, shopify } = setup();
    const ids = [...shopify.state.customers.keys()];
    const metafields = Array.from({ length: 60 }, (_, i) => ({
      ownerId: ids[i % ids.length]!,
      namespace: '$app:staff-store',
      key: `k${i}`,
      value: { i },
    }));
    await setJsonMetafields(admin, metafields);
    expect(shopify.state.calls).toEqual(['MetafieldsSet', 'MetafieldsSet', 'MetafieldsSet']);
    expect(shopify.metafield(ids[0]!, 'k0')).toEqual({ i: 0 });
  });
});

describe('createAdminClient edge cases', () => {
  const noSleep = { sleep: () => Promise.resolve() };

  it('caps a very long Retry-After at maxDelayMs', async () => {
    const sleeps: number[] = [];
    let calls = 0;
    const client = createAdminClient(
      () => {
        calls++;
        return Promise.resolve(
          calls === 1 ? { status: 429, retryAfterSeconds: 3600 } : { status: 200, body: { data: { ok: true } } },
        );
      },
      { maxDelayMs: 15_000, sleep: (ms) => (sleeps.push(ms), Promise.resolve()) },
    );
    await expect(client.request('query A { shop { id } }')).resolves.toEqual({ ok: true });
    expect(sleeps).toEqual([15_000]);
  });

  it('fails a 4xx at once, without retrying', async () => {
    let calls = 0;
    const client = createAdminClient(() => {
      calls++;
      return Promise.resolve({ status: 403, body: { errors: [{ message: 'Access denied' }] } });
    }, noSleep);
    const error = await client.request('query A { shop { id } }').catch((caught: unknown) => caught);
    expect(error).toMatchObject({ kind: 'client', attempts: 1 });
    expect(calls).toBe(1);
  });

  it('fails a reply without data', async () => {
    const client = createAdminClient(() => Promise.resolve({ status: 200, body: {} }), noSleep);
    await expect(client.request('query A { shop { id } }')).rejects.toThrow('A: no data in the reply');
  });

  it('never repeats a money mutation after a lost connection, and reports the outcome as unknown', async () => {
    let calls = 0;
    const client = createAdminClient(() => {
      calls++;
      return Promise.reject(new TypeError('fetch failed'));
    }, noSleep);
    const error = await client
      .request('mutation Credit { x }', {}, { retry: 'throttle-only' })
      .catch((caught: unknown) => caught);
    expect(calls).toBe(1);
    expect(error).toMatchObject({ kind: 'network', outcomeUnknown: true });
  });
});

describe('shopifyTransport', () => {
  it('maps the errors @shopify/shopify-api throws onto retryable results', async () => {
    const throttling = Object.assign(new Error('throttled'), { response: { code: 429, retryAfter: '2' } });
    const internal = Object.assign(new Error('boom'), { response: { code: 502 } });
    const graphqlError = Object.assign(new Error('GraphQL'), {
      body: { errors: [{ message: 'Throttled', extensions: { code: 'THROTTLED' } }] },
    });
    const transport = (error: Error) => shopifyTransport(() => Promise.reject(error));

    await expect(transport(throttling)('query A { shop { id } }')).resolves.toEqual({
      status: 429,
      retryAfterSeconds: 2,
    });
    await expect(transport(internal)('query A { shop { id } }')).resolves.toMatchObject({ status: 502 });
    await expect(transport(graphqlError)('query A { shop { id } }')).resolves.toMatchObject({
      status: 200,
      body: { errors: [{ extensions: { code: 'THROTTLED' } }] },
    });
    await expect(transport(new TypeError('fetch failed'))('query A { shop { id } }')).rejects.toThrow('fetch failed');
  });

  it('maps the Response that shopify-app-react-router throws on HTTP errors', async () => {
    const thrown = (response: Response) => shopifyTransport(() => Promise.reject(response));
    await expect(
      thrown(new Response('{"errors":"Exceeded 2 calls per second"}', { status: 429 }))('query A { shop { id } }'),
    ).resolves.toMatchObject({ status: 429, retryAfterSeconds: null });
    await expect(
      thrown(new Response('', { status: 429, headers: { 'Retry-After': '3' } }))('query A { shop { id } }'),
    ).resolves.toMatchObject({ status: 429, retryAfterSeconds: 3 });
    await expect(thrown(new Response('oops', { status: 503 }))('query A { shop { id } }')).resolves.toEqual({
      status: 503,
      retryAfterSeconds: null,
      body: undefined,
    });
  });

  it('passes 401 and redirects through untouched, without retrying them', async () => {
    const unauthorized = new Response(null, {
      status: 401,
      headers: { 'X-Shopify-Retry-Invalid-Session-Request': '1' },
    });
    let calls = 0;
    const client = createAdminClient(
      shopifyTransport(() => {
        calls++;
        return Promise.reject(unauthorized);
      }),
      { sleep: () => Promise.resolve() },
    );
    await expect(client.request('query A { shop { id } }')).rejects.toBe(unauthorized);
    expect(calls).toBe(1);
  });

  it('retries a 5xx Response on a read, and reports a money mutation as outcome unknown', async () => {
    let calls = 0;
    const flaky = shopifyTransport(() => {
      calls++;
      return calls === 1
        ? Promise.reject(new Response('', { status: 502 }))
        : Promise.resolve(new Response(JSON.stringify({ data: { ok: true } })));
    });
    const client = createAdminClient(flaky, { sleep: () => Promise.resolve() });
    await expect(client.request('query A { shop { id } }')).resolves.toEqual({ ok: true });
    expect(calls).toBe(2);

    const failing = createAdminClient(
      shopifyTransport(() => Promise.reject(new Response('', { status: 502 }))),
      { sleep: () => Promise.resolve() },
    );
    const error = await failing
      .request('mutation Credit { x }', {}, { retry: 'throttle-only' })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AdminApiError);
    expect((error as AdminApiError).outcomeUnknown).toBe(true);
  });

  it('reads a successful Response', async () => {
    const transport = shopifyTransport(() => Promise.resolve(new Response(JSON.stringify({ data: { ok: true } }))));
    await expect(transport('query A { shop { id } }')).resolves.toEqual({ status: 200, body: { data: { ok: true } } });
  });
});
