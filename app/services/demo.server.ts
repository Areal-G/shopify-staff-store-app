// Demo mode runs the admin UI outside Shopify: no OAuth, no session token, and the Admin API is the
// in-memory Admin API from ./memory-admin. It exists for screenshots, the end-to-end tests and trying the app
// without a Shopify store. Because it skips authentication, it refuses to start unless the app's URL
// is a local address.

import { DEMO_SHOP_DOMAIN, MemoryAdminApi } from './memory-admin';

export { DEMO_SHOP_DOMAIN };

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

export function isDemoMode(): boolean {
  return process.env.DEMO_MODE === '1';
}

function isLocalHost(host: string): boolean {
  return LOCAL_HOSTS.has(host) || host.endsWith('.localhost');
}

/**
 * Throws when demo mode is on outside a developer's machine, so it cannot be deployed by accident: the app
 * URL must be a local address, and a production server (react-router-serve, which listens on every
 * interface unless HOST says otherwise) must be bound to the loopback interface.
 */
export function assertDemoModeIsLocal(env: NodeJS.ProcessEnv = process.env): void {
  if (env.DEMO_MODE !== '1') return;
  const appUrl = env.SHOPIFY_APP_URL || 'http://localhost';
  let host: string;
  try {
    host = new URL(appUrl).hostname;
  } catch {
    throw new Error(`DEMO_MODE=1 needs a local SHOPIFY_APP_URL, got "${appUrl}"`);
  }
  if (!isLocalHost(host)) {
    throw new Error(
      `DEMO_MODE=1 turns off Shopify authentication and only runs on localhost; SHOPIFY_APP_URL is ${appUrl}`,
    );
  }
  if (env.NODE_ENV === 'production' && !(env.HOST && isLocalHost(env.HOST))) {
    throw new Error('DEMO_MODE=1 with a production build needs HOST=127.0.0.1 (npm run start:demo sets it)');
  }
}

declare global {
  var demoAdminApi: MemoryAdminApi | undefined;
}

/** One in-memory Admin API per process (kept on globalThis so development reloads keep its state). */
export function demoAdminApi(): MemoryAdminApi {
  globalThis.demoAdminApi ??= new MemoryAdminApi();
  return globalThis.demoAdminApi;
}

/** Tests start each case from a fresh sample shop. */
export function resetDemoAdminApi(api?: MemoryAdminApi): MemoryAdminApi {
  globalThis.demoAdminApi = api ?? new MemoryAdminApi();
  return globalThis.demoAdminApi;
}
