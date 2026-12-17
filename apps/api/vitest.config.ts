import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@bifrost/shared': r('../../packages/shared/src/index.ts'),
      '@bifrost/engine': r('../../packages/engine/src/index.ts'),
    },
  },
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts', 'src/**/*.test.ts'],
    setupFiles: ['test/setup.ts'],
    // Integration tests share one in-memory MongoDB per worker; keep files isolated.
    pool: 'forks',
    testTimeout: 30_000,
    hookTimeout: 120_000,
  },
});
