// The public demo sends nothing out of the app: emails stay in the outbox (email.server.ts never hands one over in
// demo mode), the app only receives webhooks and never sends any, and the Admin API it calls is the one in memory.
// This turns the last point into a rule: in the public demo, a fetch to anywhere but this machine fails, and says so
// in the log.

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

export class OutboundRequestBlocked extends Error {}

type Fetch = typeof globalThis.fetch;

/** The fetch functions this module made, so wrapping twice is noticed. */
const BLOCKED = new WeakSet<Fetch>();

/** Wraps `target.fetch` (globalThis by default) so it refuses every host but this machine. Safe to call twice. */
export function blockOutboundFetch(target: { fetch: Fetch } = globalThis, log: (line: string) => void = console.error) {
  const original = target.fetch;
  if (BLOCKED.has(original)) return;
  const guarded: Fetch = (input, init) => {
    let host: string | null = null;
    try {
      const url = new URL(input instanceof Request ? input.url : input);
      host = LOOPBACK.has(url.hostname) ? null : url.host;
    } catch {
      // Not an absolute URL: fetch refuses it on its own.
    }
    if (host !== null) {
      log(`[demo] blocked an outbound request to ${host}`);
      return Promise.reject(new OutboundRequestBlocked(`The public demo makes no requests outside the app (${host})`));
    }
    return original(input, init);
  };
  BLOCKED.add(guarded);
  target.fetch = guarded;
}
