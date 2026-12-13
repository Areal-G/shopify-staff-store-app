// Demo mode runs the admin UI outside Shopify: no OAuth, no session token, and the Admin API is the
// in-process fake from ./fake-admin. It exists for screenshots, the end-to-end tests and trying the app
// without a Shopify store. Because it skips authentication, it refuses to start unless the app's URL
// is a local address.

import { DEMO_SHOP_DOMAIN, FakeAdminApi } from './fake-admin';

export { DEMO_SHOP_DOMAIN };

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

export function isDemoMode(): boolean {
  return process.env.DEMO_MODE === '1';
}

/** Throws when demo mode is on for an app URL that is not local, so it cannot be deployed by accident. */
export function assertDemoModeIsLocal(appUrl = process.env.SHOPIFY_APP_URL ?? 'http://localhost'): void {
  if (!isDemoMode()) return;
  let host: string;
  try {
    host = new URL(appUrl || 'http://localhost').hostname;
  } catch {
    throw new Error(`DEMO_MODE=1 needs a local SHOPIFY_APP_URL, got "${appUrl}"`);
  }
  if (!LOCAL_HOSTS.has(host) && !host.endsWith('.localhost')) {
    throw new Error(
      `DEMO_MODE=1 turns off Shopify authentication and only runs on localhost; SHOPIFY_APP_URL is ${appUrl}`,
    );
  }
}

declare global {
  var demoAdminApi: FakeAdminApi | undefined;
}

/** One fake Shopify per process (kept on globalThis so development reloads keep its state). */
export function demoAdminApi(): FakeAdminApi {
  globalThis.demoAdminApi ??= new FakeAdminApi();
  return globalThis.demoAdminApi;
}

/** Tests start each case from a fresh fake shop. */
export function resetDemoAdminApi(api?: FakeAdminApi): FakeAdminApi {
  globalThis.demoAdminApi = api ?? new FakeAdminApi();
  return globalThis.demoAdminApi;
}
