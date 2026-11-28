import { defineConfig } from 'vitest/config';

// Integration tests (scope.md §11.2): the real Nest app against a throwaway
// Postgres schema per test file. Run with `npm run test:int`.
export default defineConfig({
  test: {
    include: ['test/**/*.e2e-spec.ts'],
    environment: 'node',
    // Each file migrates and seeds its own schema on a remote database.
    hookTimeout: 120_000,
    testTimeout: 30_000,
  },
});
