import { defineConfig } from 'tsup';

export default defineConfig({
  // One entry point, because that is what the manifest publishes. The four subpath bundles
  // (`types`, `interfaces`, `di`, `exceptions`) were built here and exported from `exports` until
  // iteration 450, and none of them resolved under the node10 resolver: a tarball has no
  // `di/index.js` at its root, only `dist/di/index.js`, so `@agentix-e/micro-kinetic-core/di`
  // answered 💀 in `attw` under node10 while being 🟢 everywhere else. No document and no consumer
  // imported them; the umbrella re-exports every symbol from `.`. Removing them leaves a package
  // whose single entry resolves in all four resolution modes, which is the surface a user should
  // have to learn.
  entry: {
    index: 'src/index.ts',
  },
  format: ['esm', 'cjs'],
  dts: true,
  clean: true,
  sourcemap: true,
  treeshake: true,
  splitting: false,
});
