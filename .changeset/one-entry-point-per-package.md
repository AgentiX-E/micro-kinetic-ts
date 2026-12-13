---
'@agentix-e/micro-kinetic-core': minor
---

**BREAKING (pre-1.0).** `@agentix-e/micro-kinetic-core` now publishes one entry point, `.`, instead of five.
The `./types`, `./interfaces`, `./di` and `./exceptions` subpaths are removed, along with the four bundles that
existed only to serve them.

Those four entry points were the package's own folder names offered to a consumer as choices, and none of them
resolved under the node10 resolver: an `exports` subpath points into the tarball, a tarball holds
`dist/di/index.js`, and nothing sits at `di/index.js`, so `attw --profile strict` reported every one of them as
unresolvable under node10 while they were green under node16-cjs, node16-esm and bundler. No document in either
repository imported them, and no workspace package did either — the umbrella re-exports every symbol from `.`.

What a consumer sees is unchanged: `import { … } from '@agentix-e/micro-kinetic-core'` is the same import it
always was, and every symbol those subpaths reached is reachable from it. What changed is that the package is now
resolvable in all four resolution modes `attw` checks, and the tarball no longer carries four duplicate bundles.
`scripts/package-shape.ts` runs `publint --strict` and `attw --profile strict` over every publishable package in
CI, and `packages/kinetic/__tests__/unit/package-shape.test.ts` refuses a second entry point without a written
reason.
