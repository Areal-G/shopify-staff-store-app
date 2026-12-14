// Which demo the app runs as, if any, and the checks that keep a demo where it belongs. Both demos skip Shopify's
// login and answer from the in-memory Admin API (./memory-admin):
//
//   DEMO_MODE=1       on a developer's machine, with the local Postgres. Refuses any address but localhost.
//   DEMO_PUBLIC=true  the hosted live demo, on a public address: its database lives in memory and starts again every
//                     hour, and it refuses to start next to a Shopify app's keys or a database, so it can never
//                     reach a real store or real data.

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Settings that belong to a real install. The public demo refuses to start when any of them is set. */
export const REAL_INSTALL_SETTINGS = ['SHOPIFY_API_KEY', 'SHOPIFY_API_SECRET', 'DATABASE_URL'] as const;

export function isPublicDemo(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.DEMO_PUBLIC === 'true';
}

export function isDemoMode(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.DEMO_MODE === '1' || isPublicDemo(env);
}

function isLocalHost(host: string): boolean {
  return LOCAL_HOSTS.has(host) || host.endsWith('.localhost');
}

/**
 * Throws when a demo would run somewhere it must not. DEMO_MODE=1 needs a local app URL and, for a production server
 * (react-router-serve listens on every interface unless HOST says otherwise), HOST on the loopback interface.
 * DEMO_PUBLIC=true may run on any address, but never with a Shopify app's keys or a database URL.
 */
export function assertDemoModeIsSafe(env: NodeJS.ProcessEnv = process.env): void {
  const flag = env.DEMO_PUBLIC;
  if (flag !== undefined && flag !== '' && flag !== 'false' && flag !== 'true') {
    throw new Error(`DEMO_PUBLIC must be "true" or unset, got "${flag}"`);
  }
  if (isPublicDemo(env)) {
    assertPublicDemoIsSafe(env);
    return;
  }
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

function assertPublicDemoIsSafe(env: NodeJS.ProcessEnv): void {
  const real = REAL_INSTALL_SETTINGS.filter((name) => env[name]);
  if (real.length > 0) {
    throw new Error(
      `DEMO_PUBLIC=true runs without Shopify and keeps its data in memory; unset ${real.join(', ')} ` +
        '(a public demo must never hold a real app key or reach a real database)',
    );
  }
  const appUrl = env.SHOPIFY_APP_URL;
  if (!appUrl) throw new Error('DEMO_PUBLIC=true needs SHOPIFY_APP_URL, the address the demo is served from');
  let protocol: string;
  try {
    protocol = new URL(appUrl).protocol;
  } catch {
    throw new Error(`DEMO_PUBLIC=true needs an http(s) SHOPIFY_APP_URL, got "${appUrl}"`);
  }
  if (protocol !== 'https:' && protocol !== 'http:') {
    throw new Error(`DEMO_PUBLIC=true needs an http(s) SHOPIFY_APP_URL, got "${appUrl}"`);
  }
}
