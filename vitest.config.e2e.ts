import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['**/*.e2e-spec.ts'],
    // Each file starts a PostgreSQL server and runs bcrypt at production cost, so tests are slow.
    testTimeout: 60_000,
    hookTimeout: 180_000,
    // Test files share no state, and each starts its own database. Run them one at a time.
    fileParallelism: false,
  },
});
