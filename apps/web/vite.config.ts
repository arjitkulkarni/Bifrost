import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@bifrost/shared': r('../../packages/shared/src/index.ts'),
      '@bifrost/engine/risk': r('../../packages/engine/src/risk/score.ts'),
      '@': r('./src'),
    },
  },
  server: {
    port: 5173,
    // Same-origin in development too: the SPA calls /api/* and Vite forwards to the API.
    proxy: {
      '/api': { target: process.env.BIFROST_API ?? 'http://localhost:4000', changeOrigin: false },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
    chunkSizeWarningLimit: 900,
    // Every browser that can run this build knows modulepreload, so the stand-in is dead weight.
    modulePreload: { polyfill: false },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}', 'test/**/*.test.{ts,tsx}'],
    css: false,
    testTimeout: 40_000,
    // The on-disk module cache is shared by every workspace. With it, full runs of this suite lost
    // the jest-dom matchers that test/setup.ts registers, so a result depended on earlier runs.
    fsModuleCache: false,
  },
});
