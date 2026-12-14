import { describe, expect, it } from 'vitest';
import { assertDemoModeIsLocal } from '../../app/services/demo.server';

describe('assertDemoModeIsLocal', () => {
  const demo = (env: Record<string, string>) => () => {
    assertDemoModeIsLocal({ DEMO_MODE: '1', ...env });
  };

  it('does nothing when demo mode is off', () => {
    expect(() => {
      assertDemoModeIsLocal({ SHOPIFY_APP_URL: 'https://staff.example.com' });
    }).not.toThrow();
  });

  it('allows local addresses', () => {
    for (const url of ['http://localhost:3000', 'http://127.0.0.1:3100', 'http://[::1]:3000', 'http://app.localhost']) {
      expect(demo({ SHOPIFY_APP_URL: url }), url).not.toThrow();
    }
    expect(demo({})).not.toThrow();
  });

  it('refuses a public URL and one it cannot read', () => {
    expect(demo({ SHOPIFY_APP_URL: 'https://staff.example.com' })).toThrow('only runs on localhost');
    expect(demo({ SHOPIFY_APP_URL: 'https://localhost.example.com' })).toThrow('only runs on localhost');
    expect(demo({ SHOPIFY_APP_URL: 'not a url' })).toThrow('needs a local SHOPIFY_APP_URL');
  });

  it('refuses a production server that listens on every interface', () => {
    expect(demo({ NODE_ENV: 'production' })).toThrow('HOST=127.0.0.1');
    expect(demo({ NODE_ENV: 'production', HOST: '0.0.0.0' })).toThrow('HOST=127.0.0.1');
    expect(demo({ NODE_ENV: 'production', HOST: '127.0.0.1' })).not.toThrow();
  });
});
