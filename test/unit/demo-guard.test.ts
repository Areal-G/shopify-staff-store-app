import { describe, expect, it } from 'vitest';
import { assertDemoModeIsSafe, isDemoMode, isPublicDemo } from '../../app/services/demo.server';

const LOCAL_URLS = ['http://localhost:3000', 'http://127.0.0.1:3100', 'http://[::1]:3000', 'http://app.localhost'];
const PUBLIC_URLS = [
  'https://fernhill-store.arealjagema.com',
  'https://staff-store.arealjagema.com',
  'http://demo.example.test',
  'https://localhost.example.com',
];

describe('assertDemoModeIsSafe: DEMO_MODE=1 (the local demo)', () => {
  const demo = (env: Record<string, string>) => () => {
    assertDemoModeIsSafe({ DEMO_MODE: '1', ...env });
  };

  it('does nothing when no demo is on', () => {
    expect(() => {
      assertDemoModeIsSafe({ SHOPIFY_APP_URL: 'https://staff.example.com' });
    }).not.toThrow();
    expect(() => {
      assertDemoModeIsSafe({ DEMO_PUBLIC: 'false', SHOPIFY_APP_URL: 'https://staff.example.com' });
    }).not.toThrow();
    expect(() => {
      assertDemoModeIsSafe({ DEMO_PUBLIC: '', SHOPIFY_APP_URL: 'https://staff.example.com' });
    }).not.toThrow();
  });

  it('allows local addresses', () => {
    for (const url of LOCAL_URLS) {
      expect(demo({ SHOPIFY_APP_URL: url }), url).not.toThrow();
    }
    expect(demo({})).not.toThrow();
  });

  it('refuses a public URL and one it cannot read', () => {
    for (const url of PUBLIC_URLS) {
      expect(demo({ SHOPIFY_APP_URL: url }), url).toThrow('only runs on localhost');
    }
    expect(demo({ SHOPIFY_APP_URL: 'not a url' })).toThrow('needs a local SHOPIFY_APP_URL');
  });

  it('refuses a production server that listens on every interface', () => {
    expect(demo({ NODE_ENV: 'production' })).toThrow('HOST=127.0.0.1');
    expect(demo({ NODE_ENV: 'production', HOST: '0.0.0.0' })).toThrow('HOST=127.0.0.1');
    expect(demo({ NODE_ENV: 'production', HOST: '127.0.0.1' })).not.toThrow();
  });

  it('keeps refusing a public URL when DEMO_PUBLIC is anything but "true"', () => {
    for (const flag of ['', 'false']) {
      expect(demo({ DEMO_PUBLIC: flag, SHOPIFY_APP_URL: 'https://staff.example.com' }), flag).toThrow(
        'only runs on localhost',
      );
    }
  });
});

describe('assertDemoModeIsSafe: DEMO_PUBLIC=true (the hosted demo)', () => {
  const publicDemo = (env: Record<string, string>) => () => {
    assertDemoModeIsSafe({ DEMO_PUBLIC: 'true', ...env });
  };

  it('runs on a public address, with or without DEMO_MODE=1, and on localhost', () => {
    for (const url of [...PUBLIC_URLS, ...LOCAL_URLS]) {
      expect(publicDemo({ SHOPIFY_APP_URL: url }), url).not.toThrow();
      expect(publicDemo({ DEMO_MODE: '1', SHOPIFY_APP_URL: url }), url).not.toThrow();
    }
  });

  it('needs no loopback HOST: a host such as Vercel serves it', () => {
    expect(publicDemo({ NODE_ENV: 'production', SHOPIFY_APP_URL: PUBLIC_URLS[0]! })).not.toThrow();
    expect(publicDemo({ NODE_ENV: 'production', HOST: '0.0.0.0', SHOPIFY_APP_URL: PUBLIC_URLS[0]! })).not.toThrow();
  });

  it('refuses to start next to a Shopify app key, an app secret or a database', () => {
    const url = { SHOPIFY_APP_URL: PUBLIC_URLS[0]! };
    expect(publicDemo({ ...url, SHOPIFY_API_KEY: 'a1b2' })).toThrow('unset SHOPIFY_API_KEY');
    expect(publicDemo({ ...url, SHOPIFY_API_SECRET: 'shpss_x' })).toThrow('unset SHOPIFY_API_SECRET');
    expect(publicDemo({ ...url, DATABASE_URL: 'postgresql://db.example.com/shop' })).toThrow('unset DATABASE_URL');
    expect(publicDemo({ ...url, SHOPIFY_API_KEY: 'a', SHOPIFY_API_SECRET: 'b', DATABASE_URL: 'c' })).toThrow(
      'unset SHOPIFY_API_KEY, SHOPIFY_API_SECRET, DATABASE_URL',
    );
  });

  it('needs an http(s) address to be served from', () => {
    expect(publicDemo({})).toThrow('needs SHOPIFY_APP_URL');
    expect(publicDemo({ SHOPIFY_APP_URL: 'not a url' })).toThrow('needs an http(s) SHOPIFY_APP_URL');
    expect(publicDemo({ SHOPIFY_APP_URL: 'ftp://demo.example.test' })).toThrow('needs an http(s) SHOPIFY_APP_URL');
  });

  it('refuses a flag it does not understand instead of guessing', () => {
    for (const flag of ['1', 'TRUE', 'yes', 'on']) {
      expect(() => {
        assertDemoModeIsSafe({ DEMO_PUBLIC: flag, SHOPIFY_APP_URL: 'https://staff.example.com' });
      }, flag).toThrow('DEMO_PUBLIC must be "true" or unset');
    }
  });
});

describe('which demo is on', () => {
  it('turns demo mode on for either flag, and the public demo only for DEMO_PUBLIC=true', () => {
    expect(isDemoMode({})).toBe(false);
    expect(isDemoMode({ DEMO_MODE: '1' })).toBe(true);
    expect(isDemoMode({ DEMO_PUBLIC: 'true' })).toBe(true);
    expect(isDemoMode({ DEMO_PUBLIC: 'false' })).toBe(false);
    expect(isPublicDemo({ DEMO_MODE: '1' })).toBe(false);
    expect(isPublicDemo({ DEMO_PUBLIC: 'true' })).toBe(true);
  });
});
