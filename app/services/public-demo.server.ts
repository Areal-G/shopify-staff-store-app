// The public demo (DEMO_PUBLIC=true) as the server sees it: every request passes the gate in demo-gate.server.ts,
// which seeds the sample shop on the first request after a cold start and starts it again every hour (or sooner
// after many changes), and Settings' reset buttons queue their reset at the same gate.

import { createContext, type MiddlewareFunction } from 'react-router';
import { demoDatabase } from '../db.server';
import { DemoGate, type DemoResetMode } from './demo-gate.server';
import { isPublicDemo } from './demo-mode.server';
import { ensureDemoSeeded, seedDemoData } from './demo-seed.server';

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

/** Root middleware: in the public demo, every request waits at the gate and leaves it when its response is ready. */
export const publicDemoMiddleware: MiddlewareFunction<Response> = async ({ request, context }, next) => {
  if (!isPublicDemo()) return next();
  const leave = await publicDemoGate().enter({ write: !READS.has(request.method) });
  context.set(demoGateSlot, { leave });
  try {
    return await next();
  } finally {
    leave();
  }
};
