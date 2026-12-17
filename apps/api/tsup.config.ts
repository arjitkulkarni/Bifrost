import { defineConfig } from 'tsup';

/**
 * Production bundle. The workspace packages (@bifrost/shared, @bifrost/engine) are bundled
 * from source so the deployed function has no build-order coupling; npm dependencies stay
 * external and are resolved from node_modules at runtime (Vercel traces them).
 */
export default defineConfig({
  entry: {
    app: 'src/app.ts',
    server: 'src/server.ts',
    worker: 'src/worker.ts',
    vercel: 'src/vercel.ts',
  },
  format: ['esm'],
  platform: 'node',
  target: 'node22',
  outDir: 'dist',
  sourcemap: true,
  clean: true,
  splitting: true,
  dts: false,
  noExternal: ['@bifrost/shared', '@bifrost/engine'],
  // Only for MONGODB_URI=memory. tsup would copy it into the bundle, because it bundles whatever
  // is not a runtime dependency.
  external: ['mongodb-memory-server-core'],
});
