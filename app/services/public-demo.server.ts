// The public demo (DEMO_PUBLIC=true) as the server sees it: every request passes the gate in demo-gate.server.ts,
// which seeds the sample shop on the first request after a cold start and starts it again every hour (or sooner
// after many changes), and Settings' reset buttons queue their reset at the same gate. Every response gets headers
// for a public site, and no request leaves the server (outbound-guard.server.ts).

import { createContext, type MiddlewareFunction } from 'react-router';
import { demoDatabase } from '../db.server';
import { DemoGate, type DemoResetMode } from './demo-gate.server';
import { isPublicDemo } from './demo-mode.server';
import { ensureDemoSeeded, seedDemoData } from './demo-seed.server';
import { blockOutboundFetch } from './outbound-guard.server';

if (isPublicDemo()) blockOutboundFetch();

/** How long one visitor's changes last before the demo starts again from the sample shop. */
export const PUBLIC_DEMO_RESET_AFTER_MS = 60 * 60 * 1000;
/** Changes (form posts) after which it starts again sooner, so the data in memory stays small. */
export const PUBLIC_DEMO_RESET_AFTER_WRITES = 500;

declare global {
  var publicDemoGate: DemoGate | undefined;
}

function database() {
  if (!demoDatabase) throw new Error('The public demo runs only with DEMO_PUBLIC=true');
  return demoDatabase;
}

/** Empties the database and seeds it as `mode`. Only the gate calls this, when no request is reading. */
async function startAgain(mode: DemoResetMode): Promise<void> {
  await database().clear();
  await seedDemoData(mode);
  globalThis.demoSeeded = Promise.resolve();
}

/** The one gate of this server process. */
export function publicDemoGate(): DemoGate {
  globalThis.publicDemoGate ??= new DemoGate({
    setup: () => ensureDemoSeeded(),
    reset: startAgain,
    maxAgeMs: PUBLIC_DEMO_RESET_AFTER_MS,
    maxWrites: PUBLIC_DEMO_RESET_AFTER_WRITES,
    drainTimeoutMs: 10_000,
    onError: (error) => {
      console.error('[demo] could not prepare the demo data', error);
    },
  });
  return globalThis.publicDemoGate;
}

/** The request's place inside the gate, so an action that resets the demo can step out before it waits. */
export const demoGateSlot = createContext<{ leave: () => void } | null>(null);

const READS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Headers for a public site. The app normally runs in a frame inside the Shopify admin; the public demo draws its
 * own frame (DemoShell) at the top of the page, so no other site may frame it.
 */
export function publicDemoHeaders(appUrl = process.env.SHOPIFY_APP_URL ?? ''): Record<string, string> {
  return {
    'Content-Security-Policy': "frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'",
    'X-Frame-Options': 'DENY',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
    'Cross-Origin-Opener-Policy': 'same-origin',
    ...(appUrl.startsWith('https://') ? { 'Strict-Transport-Security': 'max-age=63072000; includeSubDomains' } : {}),
  };
}

function withPublicHeaders(response: Response): Response {
  const headers = publicDemoHeaders();
  try {
    for (const [name, value] of Object.entries(headers)) response.headers.set(name, value);
    return response;
  } catch {
    // Some responses (Response.redirect) have read-only headers: copy them into a new response.
    const copy = new Response(response.body, response);
    for (const [name, value] of Object.entries(headers)) copy.headers.set(name, value);
    return copy;
  }
}

/** Root middleware: in the public demo, every request waits at the gate and leaves it when its response is ready. */
export const publicDemoMiddleware: MiddlewareFunction<Response> = async ({ request, context }, next) => {
  if (!isPublicDemo()) return next();
  const leave = await publicDemoGate().enter({ write: !READS.has(request.method) });
  context.set(demoGateSlot, { leave });
  try {
    return withPublicHeaders(await next());
  } finally {
    leave();
  }
};
