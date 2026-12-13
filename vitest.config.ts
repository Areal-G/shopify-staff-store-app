import tsconfigPaths from 'vite-tsconfig-paths';
import { defineConfig } from 'vitest/config';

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
          // One database, one file at a time: each test starts from empty tables.
          fileParallelism: false,
          testTimeout: 20_000,
          hookTimeout: 60_000,
        },
      },
    ],
  },
});
