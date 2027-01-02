# Contributing to Micro-Kinetic

Thank you for contributing to Micro-Kinetic — a deterministic root-cause analysis engine for
microservices whose ranking is a multi-signal scorer calibrated on public benchmarks, shipped
alongside optional analysis stages (segmentation, denoising, fleet scaling, cascade simulation).

## Development setup

```bash
git clone https://github.com/AgentiX-E/micro-kinetic-ts.git
cd micro-kinetic-ts
pnpm install --frozen-lockfile
pnpm build
```

**Requirements**: Node.js ≥ 22.19, pnpm 9.15 (pinned by `packageManager`).

## Package structure

One publishable package, `@agentix-e/micro-kinetic`, with **one entry point** (`exports: { "." }`)
and **one bin** (`micro-kinetic`). One `package.json`, one `tsconfig` pair, one `vitest.config.ts`,
one `build.mjs` — no Nx, no workspace protocol, no Changesets linked groups.

```
src/
├── kinetic/        scenario API (analyze, denoise, createKinetic) · DI assembly · CLI · pipeline
├── core/           zero-dependency contracts: types, interfaces, DI tokens, exceptions
├── ai/             provider-agnostic chat and embedding transports
├── tree/           TreePruner — cycle pruning, multi-signal scoring and ranking
├── cutting/        cutting algorithm — chronic fault detection
├── noise/          Stosszahlansatz — alert denoising
├── scaling/        BBGKY hierarchy and Boltzmann-Grad analysis
├── wave/           wave kinetic equation — alert propagation
├── causal/         causal direction providers and orchestrators
├── optimize/       weight search and ablation
├── storage-fs/     filesystem persistence
├── storage-browser/ browser persistence
└── storage-remote/ remote persistence
```

Domains import each other by relative path inside the one package. The published version is the
single manifest's version. `bin/` holds the CLI shim, `benchmarks/` and `integration-tests/` are
test-time only, `assets/` holds documentation figures.

## Commands

| Command | Description |
| --- | --- |
| `pnpm build` | Build the single entry (ESM + CJS + both declaration flavours) |
| `pnpm test` | Run all unit tests (one vitest config, inline projects per domain) |
| `pnpm test:all` | Unit + integration tests |
| `pnpm coverage` | Coverage gate — all four dimensions ≥ 95 % |
| `pnpm lint` | oxlint across source and test trees |
| `pnpm format` | Auto-format with Prettier |
| `pnpm format:check` | Format check (CI) |
| `pnpm typecheck` | TypeScript check (source + test/benchmark leg) |
| `pnpm verify` | `format:check` + `lint` + `typecheck` + `test` + deterministic contract check |
| `pnpm check:publish` | `publint --strict` and `attw --profile strict` on the packed tarball |
| `pnpm check:publish:static` | Static export-map / bin / scope shape check |
| `pnpm benchmark` | Synthetic benchmark suite |

Run one domain's tests with a vitest project filter:

```bash
pnpm exec vitest run --project @agentix-e/micro-kinetic-kinetic
```

## Coverage standards

Every dimension is gated at **≥ 95 %** in one run over `src/**`:

| Dimension | Threshold |
| --- | --- |
| Statements | ≥ 95 % |
| Branches | ≥ 95 % |
| Functions | ≥ 95 % |
| Lines | ≥ 95 % |

The provider is `v8`. Barrel `index.ts` files, pure type files and DI registry files are excluded by
the root vitest config only where they contain no executable logic. There is no
`continue-on-error`, no skipped suite, no `|| true` escape hatch: the same command runs locally and
in CI.

## Testing philosophy

**Discovery-driven, not padding-driven.** Every test must exercise a real failure mode or edge case.
A test written only to move a number is a defect in review.

- **Boundary-driven**: an uncovered branch is an untested decision. Test the decision.
- **Deterministic**: fixed seeds (`SyntheticBenchmarkGenerator(42)`), no wall-clock or random data.
- **Real dependencies over mocks**: prefer the real container and real engines. Re-register a DI
  token only when the dependency is a network boundary that cannot run offline.
- **Regression-first**: reproduce a bug in a failing test, then fix the engine.

## Commit conventions

[Conventional Commits](https://www.conventionalcommits.org/):

```
type(scope): description

- Detail lines
```

Common types: `feat`, `fix`, `test`, `refactor`, `style`, `docs`, `ci`, `chore`.

**All commit messages, code comments and external documentation must be in English.** Internal
working notes (audits, iteration logs) belong in the companion repository, not here.

## CI pipeline

On every push to `master` and every pull request:

1. **Verify** — format, lint, typecheck, full unit suite, deterministic contract check
2. **Coverage** — one v8 run over `src/**`, four dimensions gated at ≥ 95 %
3. **Build** — tsup single-entry build, then the static publish-shape check
4. **Integration** — separately named integration suites
5. **Benchmark** — dataset benchmarks (cached datasets)
6. **Release** — manual or tag-triggered; publishes with npm Trusted Publishing (OIDC), no long-lived
   npm token

## Dependency injection

The container lives in `src/core/di` and uses symbol tokens:

```typescript
import { Container, DI_TOKENS, TreePruner } from '@agentix-e/micro-kinetic';
import type { IRCAEngine } from '@agentix-e/micro-kinetic';

const container = new Container();
container.register(DI_TOKENS.RCA_ENGINE, () => new TreePruner());
const engine = container.resolve<IRCAEngine>(DI_TOKENS.RCA_ENGINE);

// In tests: replace a registration
container.remove(DI_TOKENS.RCA_ENGINE);
container.register(DI_TOKENS.RCA_ENGINE, () => testEngine);
```

All tokens are `Symbol.for('micro-kinetic:*')` — avoid magic strings.

## Release

1. Bump `version` in the single `package.json`.
2. Open a PR; merge only when every check is green.
3. Maintainers tag `v<version>` (or dispatch the release workflow with `publish: true`).
4. The release workflow rebuilds, verifies, checks the packed shape and publishes with provenance
   through npm Trusted Publishing. It does not run on ordinary pushes to `master`.

## Further reading

- [ARCHITECTURE.md](./ARCHITECTURE.md) — theory mapping and internal layers
- [USER_GUIDE.md](./USER_GUIDE.md) — how the library is meant to be used
- [BENCHMARKS.md](./BENCHMARKS.md) — measured results and provenance
- [AgentiX-E/micro-kinetic-ts-docs](https://github.com/AgentiX-E/micro-kinetic-ts-docs) — internal
  audit and iteration records (not shipped in this repository)
