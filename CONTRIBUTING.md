# Contributing to Micro-Kinetic TS

Thank you for contributing to Micro-Kinetic TS — the TypeScript implementation of Deng Yu's kinetic theory applied to AIOps root cause analysis.

## Development Setup

```bash
git clone https://github.com/AgentiX-E/micro-kinetic-ts.git
cd micro-kinetic-ts
pnpm install --frozen-lockfile
pnpm build
```

**Requirements**: Node.js ≥22, pnpm ≥9.15.0 (auto-detected from `packageManager`).

## Package Structure

One publishable package `@agentix-e/micro-kinetic` with 14 subpath exports (`.` plus one per domain). One `package.json`, one `tsconfig.json` pair, one `vitest.config.ts`, one `build.mjs` — no Nx, no workspace protocol, no Changesets linked groups.

```
src/
├── kinetic/         →  '.'        Umbrella: DI assembly + CLI + Pipeline + Scenario API
├── core/            →  './core'   Zero-dependency contracts (types, interfaces, DI tokens, exceptions)
├── ai/              →  './ai'     Embedding / LLM provider abstraction
├── tree/            →  './tree'   Collision Tree RCA engine
├── cutting/         →  './cutting'  Cutting algorithm — chronic fault detection
├── noise/           →  './noise'  Stosszahlansatz — alert denoising
├── scaling/         →  './scaling'  BBGKY hierarchy + Boltzmann-Grad scaling
├── wave/            →  './wave'   Wave kinetic equation — alert propagation
├── causal/          →  './causal'  Causal inference (measurement harness; not in the umbrella namespace)
├── optimize/        →  './optimize'  Weight search and ablation
├── storage-fs/      →  './storage-fs'    Filesystem store
├── storage-browser/ →  './storage-browser'  Browser store
└── storage-remote/  →  './storage-remote'  Remote store
```

Domains import each other by relative path inside the one package. The version is the single manifest's version.

## Commands

| Command | Description |
|---------|-------------|
| `pnpm build` | Build the one package (ESM + CJS + both declaration flavours, 14 subpaths) |
| `pnpm test` | Run all unit tests (one vitest config, inline projects per domain) |
| `pnpm test:all` | Run unit + integration tests |
| `pnpm coverage` | Run the coverage gate (all four dimensions ≥95%) |
| `pnpm lint` | Run oxlint across all source files |
| `pnpm format` | Auto-format with Prettier |
| `pnpm format:check` | Check formatting (CI) |
| `pnpm typecheck` | TypeScript type checking (source + workspace legs) |
| `pnpm verify` | format:check + lint + typecheck + test — the local/CI gate |
| `pnpm benchmark` | Run synthetic benchmark suite |

To run one domain's suites, use vitest's project filter:
```bash
pnpm exec vitest run --project @agentix-e/micro-kinetic-core
```

## Coverage Standards

Every package must maintain **≥95% coverage** on all four dimensions:

| Dimension | Threshold |
|-----------|-----------|
| Statements | ≥95% |
| Branches | ≥95% |
| Functions | ≥95% |
| Lines | ≥95% |

Coverage provider is `v8` (vitest). Barrel `index.ts` files, pure type files, and DI registry files are excluded from coverage. See each package's `vitest.config.ts` for exact exclusion rules.

## Testing Philosophy

**Discovery-driven, not padding-driven.** Every test must exercise a real failure mode or edge case — never write tests just to hit coverage numbers.

- **Boundary-driven**: Each uncovered branch represents an untested decision path. Add tests that exercise the boundary conditions.
- **Deterministic**: Use fixed seeds (`SyntheticBenchmarkGenerator(42)`) for reproducible results. No random data in tests.
- **Isolation**: Mock DI dependencies via the Container. Test each component independently before integration.

## Commit Conventions

All commits follow [Conventional Commits](https://www.conventionalcommits.org/):

```
type(scope): description

- Bullet points for details
```

Common types: `feat`, `fix`, `test`, `refactor`, `style`, `docs`, `ci`, `chore`.

**All commit messages, code comments, and documentation must be in English.**

## CI Pipeline

On every push to `master`:
1. **Verify** — format check + oxlint + typecheck + the full vitest suite (one gate, all domains)
2. **Coverage** — one v8 run over `src/**`, all four dimensions gated at ≥95%
3. **Build** — tsup ESM + CJS + declarations, then the publish-shape static check
4. **Integration** — separately named integration suites (live endpoints only)
5. **Release** — publishes the single package when its version is not yet on npm (requires `NPM_TOKEN`)
6. **Benchmark** — RCAEval / CloudOpsBench / FSE'26 dataset benchmarks (cache from `cache-datasets`)

## Dependency Injection

The project uses a custom Symbol-based DI container (`Container` in core). Key patterns:

```typescript
// Registration
container.register(DI_TOKENS.RCA_ENGINE, (c) => new CollisionTreeRCAEngine(c));

// Resolution
const engine = container.resolve<IRCAEngine>(DI_TOKENS.RCA_ENGINE);

// Testing with mocks
container.remove(DI_TOKENS.RCA_ENGINE);
container.register(DI_TOKENS.RCA_ENGINE, () => mockEngine);
```

All DI tokens are `Symbol.for('micro-kinetic:*')` — avoid magic strings.

## Architecture

For detailed architecture, see [ARCHITECTURE.md](./ARCHITECTURE.md).
For the underlying theory, see the [research paper](./micro-kinetic-ts-docs/PAPER.md).
For the audit and evaluation framework, see [AUDIT.md](./micro-kinetic-ts-docs/AUDIT.md).
