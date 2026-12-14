import tsconfigPaths from 'vite-tsconfig-paths';
import { defineConfig } from 'vitest/config';

const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgresql://staffstore:local-dev-only@127.0.0.1:5442/staffstore_test';

// Kept apart from vite.config.ts so the React Router plugin does not load during tests.
export default defineConfig({
  plugins: [tsconfigPaths()],
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          include: ['test/unit/**/*.test.ts', 'extensions/*/tests/**/*.test.ts'],
          exclude: ['extensions/*/tests/**/*.wasm.test.ts'],
        },
      },
      {
        extends: true,
        test: {
          // The checkout Function compiled to WebAssembly and run by Shopify's function runner.
          name: 'function',
          include: ['extensions/*/tests/**/*.wasm.test.ts'],
          testTimeout: 20_000,
          hookTimeout: 200_000,
        },
      },
      {
        extends: true,
        test: {
          name: 'integration',
          include: ['test/integration/**/*.test.ts'],
          globalSetup: ['test/support/global-setup.ts'],
          setupFiles: ['test/support/fixed-clock.ts'],
          env: {
            DATABASE_URL: TEST_DATABASE_URL,
            TEST_DATABASE_URL,
            DEMO_MODE: '1',
            SHOPIFY_API_KEY: 'test-api-key',
            SHOPIFY_API_SECRET: 'test-webhook-secret',
            SHOPIFY_APP_URL: 'http://localhost:3000',
          },
          // One database, one file at a time: each test starts from empty tables.
          fileParallelism: false,
          testTimeout: 20_000,
          hookTimeout: 60_000,
        },
      },
    ],
  },
});
