import { describe, expect, it } from 'vitest';
import { blockOutboundFetch, OutboundRequestBlocked } from '../../app/services/outbound-guard.server';

function target() {
  const calls: string[] = [];
  const log: string[] = [];
  const holder = {
    fetch: ((input: string | URL | Request) => {
      calls.push(input instanceof Request ? input.url : String(input));
      return Promise.resolve(new Response('ok'));
    }) as typeof fetch,
  };
  blockOutboundFetch(holder, (line) => log.push(line));
  return { holder, calls, log };
}

describe('blockOutboundFetch (public demo)', () => {
  it('refuses Shopify, any other host and a Request object, and logs each', async () => {
    const { holder, calls, log } = target();
    await expect(holder.fetch('https://fernhill-supply.myshopify.com/admin/api/2026-10/graphql.json')).rejects.toThrow(
      OutboundRequestBlocked,
    );
    await expect(holder.fetch(new URL('https://api.postmarkapp.com/email'))).rejects.toThrow('outside the app');
    await expect(holder.fetch(new Request('https://hooks.example.com/x', { method: 'POST' }))).rejects.toThrow(
      OutboundRequestBlocked,
    );
    expect(calls).toEqual([]);
    expect(log).toEqual([
      '[demo] blocked an outbound request to fernhill-supply.myshopify.com',
      '[demo] blocked an outbound request to api.postmarkapp.com',
      '[demo] blocked an outbound request to hooks.example.com',
    ]);
  });

  it('lets requests to this machine through', async () => {
    const { holder, calls } = target();
    for (const url of ['http://localhost:4531/app', 'http://127.0.0.1:9001/x', 'http://[::1]:3000/']) {
      expect(await (await holder.fetch(url)).text()).toBe('ok');
    }
    expect(calls).toHaveLength(3);
  });

  it('wraps only once', async () => {
    const { holder, log } = target();
    blockOutboundFetch(holder, (line) => log.push(line));
    await expect(holder.fetch('https://example.com')).rejects.toThrow(OutboundRequestBlocked);
    expect(log).toHaveLength(1);
  });
});
