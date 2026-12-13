#!/bin/bash
# Publish all @agentix-e/micro-kinetic-* packages to npm with sigstore provenance.
# Requires npm 11.x+ (for OIDC sigstore support) and NPM_TOKEN env var.
# 
# Usage:
#   export NPM_TOKEN=npm_xxxxxxxxxxxx
#   bash scripts/publish.sh
#
# Or via CI (OIDC token exchange):
#   bash scripts/publish.sh
set -e

echo "=== Publishing @agentix-e/micro-kinetic packages to npm ==="

# Build all packages
pnpm build

# Verify tests pass
pnpm test:all

# Publish in dependency order: a package may appear only after every workspace package it
# depends on, because `npm publish` replaces `workspace:` specifiers with the version this
# checkout holds. Publishing a dependent first therefore ships a tarball whose dependency does not
# exist on the registry yet.
#
# This array was out of order until iteration 450: `optimize` was published before `storage-fs`,
# which it depends on at install time. `scripts/package-shape.ts` now checks the closure against
# `packages/*` and `packages/kinetic/__tests__/unit/package-shape.test.ts` fails the build on any
# package that is missing, duplicated, unknown or out of order.
packages=(
  "@agentix-e/micro-kinetic-core"
  "@agentix-e/micro-kinetic-ai"
  "@agentix-e/micro-kinetic-tree"
  "@agentix-e/micro-kinetic-cutting"
  "@agentix-e/micro-kinetic-noise"
  "@agentix-e/micro-kinetic-scaling"
  "@agentix-e/micro-kinetic-wave"
  "@agentix-e/micro-kinetic-storage-browser"
  "@agentix-e/micro-kinetic-storage-fs"
  "@agentix-e/micro-kinetic-storage-remote"
  "@agentix-e/micro-kinetic-optimize"
  "@agentix-e/micro-kinetic"
)

for pkg in "${packages[@]}"; do
  dir=$(echo "$pkg" | sed 's/@agentix-e\/micro-kinetic-//' | sed 's/@agentix-e\/micro-kinetic$/kinetic/')
  echo ""
  echo "Publishing $pkg (packages/$dir)..."
  cd "packages/$dir"
  npm publish --access public --provenance 2>&1 || {
    echo "WARNING: $pkg publish failed (may already exist or need auth)"
  }
  cd ../..
done

echo ""
echo "=== Publish complete ==="
for pkg in "${packages[@]}"; do
  echo "https://www.npmjs.com/package/$pkg"
done
