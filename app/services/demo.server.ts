// Demo mode runs the admin UI outside Shopify: no OAuth, no session token, and the Admin API is the
// in-memory Admin API from ./memory-admin. It exists for screenshots, the end-to-end tests, trying the app
// without a Shopify store and the hosted live demo. Because it skips authentication, it only starts where
// ./demo-mode.server.ts allows: on localhost, or as the public demo with nothing real behind it.

import { DEMO_SHOP_DOMAIN, MemoryAdminApi } from './memory-admin';

export { DEMO_SHOP_DOMAIN };
export { assertDemoModeIsSafe, isDemoMode, isPublicDemo } from './demo-mode.server';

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
