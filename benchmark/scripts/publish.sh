#!/bin/bash
# Publish the single @agentix-e/micro-kinetic package to npm with sigstore
# provenance. The 13-package workspace was collapsed into one tarball with 14
# subpath exports, so there is no dependency order to honour any more: one
# build, one test gate, one publish.
# Requires npm 11.x+ (OIDC sigstore) and either NPM_TOKEN or CI OIDC exchange.
#
# Usage:
#   export NPM_TOKEN=npm_xxxxxxxxxxxx
#   bash scripts/publish.sh
set -e

# A single-element array: `scripts/package-shape.ts` reads this exact array and
# checks it against the manifest, so the script and the published name cannot
# drift apart. The array shape is kept rather than a bare variable for that
# reason — a hand-edited name that disagrees with package.json fails the gate.
packages=(
  "@agentix-e/micro-kinetic"
)

echo "=== Publishing ${packages[0]} to npm ==="

pnpm build
pnpm test:all
pnpm check:publish:static

echo ""
echo "Publishing ${packages[0]} (single package, 14 subpath exports)..."
npm publish --access public --provenance

echo ""
echo "=== Publish complete ==="
echo "https://www.npmjs.com/package/${packages[0]}"
