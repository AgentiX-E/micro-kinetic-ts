/**
 * The published artifact, consumed the way a user consumes it.
 *
 * Every other test in this repository imports `src/`. That is the right thing to test and the wrong thing to
 * ship: what a user receives is a tarball whose manifest decides which declaration file a resolver finds,
 * which entry point `require` lands on, and which files npm uploads. None of those decisions is exercised by
 * a test that resolves `src` through a vitest alias — and all of them were wrong somewhere in this repository.
 *
 * So this suite packs the real packages, unpacks them into a clean `node_modules` with no aliases and no
 * workspace links, and runs three consumers against it:
 *
 * 1. an ES module (`node esm.mjs`),
 * 2. a CommonJS module (`node cjs.cjs`),
 * 3. a TypeScript consumer under `moduleResolution: node16`, once as ESM and once as CJS.
 *
 * The third one is why the suite exists. `tsup` has always emitted `index.d.cts`, and until this iteration
 * nothing pointed at it: `exports.types` named `index.d.ts` for both module systems, so a CommonJS TypeScript
 * consumer was refused with `TS1479: The current file is a CommonJS module whose imports will produce
 * 'require' calls; however, the referenced file is an ECMAScript module`. The runtime was fine; the types were
 * sealed shut. A consumer cannot see that distinction, which is exactly why it has to be measured here.
 *
 * Precondition: `dist/` must exist. The suite fails loudly rather than skipping — a skipped packaging test is
 * the state this repository was in.
 *
 * Run with `pnpm test:consumer` (the `pack-consumer` CI job does the same after building).
 */

import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const TSC = join(REPO_ROOT, 'node_modules', 'typescript', 'bin', 'tsc');

/** The packages a user installs — the umbrella and everything it re-exports. */
const PRODUCT_PACKAGES = [
  'core',
  'ai',
  'tree',
  'cutting',
  'noise',
  'scaling',
  'wave',
  'optimize',
  'storage-fs',
  'storage-browser',
  'storage-remote',
  'kinetic',
];

interface PackedManifest {
  readonly name: string;
  readonly dependencies?: Record<string, string>;
  readonly optionalDependencies?: Record<string, string>;
  readonly files?: readonly string[];
  readonly engines?: { readonly node?: string };
}

let staging = '';
let app = '';
const manifests = new Map<string, PackedManifest>();
const tarballEntries = new Map<string, readonly string[]>();

function run(command: string, args: readonly string[], cwd: string): string {
  return execFileSync(command, args, { cwd, encoding: 'utf8', stdio: 'pipe' });
}

/** Where an external dependency lives in this workspace's install. */
function locateDependency(dep: string): string | undefined {
  const direct = join(REPO_ROOT, 'node_modules', dep);
  if (existsSync(direct)) return direct;
  for (const entry of readdirSync(join(REPO_ROOT, 'packages'))) {
    const nested = join(REPO_ROOT, 'packages', entry, 'node_modules', dep);
    if (existsSync(nested)) return nested;
  }
  return undefined;
}

beforeAll(() => {
  // The precondition is stated, not assumed: a packaging test that silently skips when there is nothing to
  // pack is a test that reports green on an unbuilt tree.
  for (const name of PRODUCT_PACKAGES) {
    for (const artefact of ['index.js', 'index.cjs', 'index.d.ts', 'index.d.cts']) {
      const path = join(REPO_ROOT, 'packages', name, 'dist', artefact);
      if (!existsSync(path)) {
        throw new Error(`packages/${name}/dist/${artefact} is missing — run \`pnpm build\` first`);
      }
    }
  }

  staging = mkdtempSync(join(tmpdir(), 'kinetic-consumer-'));
  app = join(staging, 'app');
  const tarballs = join(staging, 'tarballs');
  mkdirSync(app, { recursive: true });
  mkdirSync(tarballs, { recursive: true });
  mkdirSync(join(app, 'node_modules', '@agentix-e'), { recursive: true });

  for (const name of PRODUCT_PACKAGES) {
    run('pnpm', ['pack', '--pack-destination', tarballs], join(REPO_ROOT, 'packages', name));
  }

  for (const entry of readdirSync(tarballs)) {
    if (!entry.endsWith('.tgz')) continue;
    const tarball = join(tarballs, entry);
    const unpacked = join(staging, 'unpacked', entry.replace(/\.tgz$/, ''));
    mkdirSync(unpacked, { recursive: true });
    run('tar', ['xzf', tarball, '-C', unpacked], staging);
    tarballEntries.set(tarball, run('tar', ['tzf', tarball], staging).split('\n').filter(Boolean));

    const manifest = JSON.parse(
      readFileSync(join(unpacked, 'package', 'package.json'), 'utf8'),
    ) as PackedManifest;
    manifests.set(manifest.name, manifest);
    renameSync(
      join(unpacked, 'package'),
      join(app, 'node_modules', ...manifest['name'].split('/')),
    );
  }

  // Third-party runtime dependencies: the exact versions the workspace install resolved, borrowed rather than
  // re-downloaded, so this test measures the package layout and not the registry's availability.
  const external = new Set<string>();
  for (const manifest of manifests.values()) {
    for (const dep of Object.keys(manifest.dependencies ?? {})) {
      if (!dep.startsWith('@agentix-e/')) external.add(dep);
    }
  }
  for (const dep of external) {
    const source = locateDependency(dep);
    if (!source)
      throw new Error(`${dep} is not installed in this workspace, so it cannot be borrowed`);
    symlinkSync(source, join(app, 'node_modules', dep));
  }
  symlinkSync(join(REPO_ROOT, 'node_modules', '@types'), join(app, 'node_modules', '@types'));

  writeFileSync(
    join(app, 'package.json'),
    JSON.stringify({ name: 'kinetic-consumer', private: true, type: 'module' }, null, 2),
  );
});

afterAll(() => {
  if (staging) rmSync(staging, { recursive: true, force: true });
});

/** The minimal input a user writes: three services, one hot series, no observability metadata. */
const FIXTURE = `
const node = (id) => ({ id, name: id, namespace: 'default', labels: {} });
const graph = {
  nodes: new Map([['gateway', node('gateway')], ['cart', node('cart')], ['db', node('db')]]),
  edges: [
    { from: 'gateway', to: 'cart', type: 'REST', callRate: 100, p99Latency: 20, errorRate: 0 },
    { from: 'cart', to: 'db', type: 'REST', callRate: 100, p99Latency: 10, errorRate: 0 },
  ],
  systemLoad: 0.5,
};
const series = (values) => [
  { serviceId: 'x', label: 'cpu', timestamps: values.map((_, i) => i * 1000), unit: '%', values: Float64Array.from(values) },
];
const metrics = new Map([
  ['gateway', series([1, 1.1, 0.9, 1, 0.95, 1.05])],
  ['cart', series([1, 1, 1.2, 0.9, 1, 1.1])],
  ['db', series([1, 1, 1, 1, 9.4, 9.8])],
]);
`;

describe('the published tarballs', () => {
  it('carry no workspace protocol and no path into this repository', () => {
    for (const [name, manifest] of manifests) {
      for (const [dep, range] of Object.entries(manifest.dependencies ?? {})) {
        // `workspace:^` in a tarball is an install that fails on the registry, and `pnpm pack` rewrites it.
        expect(range, `${name} ships ${dep} at ${range}`).not.toContain('workspace:');
        expect(range.startsWith('file:'), `${name} ships ${dep} as a local path`).toBe(false);
      }
    }
  });

  it('contain the declaration files both module systems resolve to', () => {
    for (const [, entries] of tarballEntries) {
      const files = entries.map((entry) => entry.replace(/^package\//, ''));
      expect(files).toContain('dist/index.d.ts');
      expect(files).toContain('dist/index.d.cts');
    }
  });

  it('contain nothing a consumer did not ask for', () => {
    for (const [tarball, entries] of tarballEntries) {
      const files = entries.map((entry) => entry.replace(/^package\//, ''));
      // The defect this pins: `optimize` declared no `files`, so npm uploaded its `coverage/` HTML report.
      const leaked = files.filter(
        (file) =>
          file.startsWith('coverage/') || file.startsWith('src/') || file.startsWith('__tests__/'),
      );
      expect(leaked, `${tarball} ships ${leaked.slice(0, 3).join(', ')}`).toEqual([]);
    }
  });

  it('declare the Node floor that makes their own dependency usable', () => {
    for (const [name, manifest] of manifests) {
      expect(manifest.engines?.node, `${name} declares no engine floor`).toBe('>=22.19.0');
    }
  });
});

describe('a consumer that installs them', () => {
  /**
   * Both TypeScript consumers are written once, here, and each is compiled against its OWN config: a test that
   * reuses the previous test's tsconfig is a test whose verdict depends on its position in the file.
   */
  beforeAll(() => {
    writeFileSync(
      join(app, 'consumer.ts'),
      `import { analyze, type RootCauseResult, type ServiceCallGraph } from '@agentix-e/micro-kinetic';

export async function rank(graph: ServiceCallGraph, metrics: Map<string, never[]>): Promise<number> {
  const causes: readonly RootCauseResult[] = await analyze(graph, metrics as never, 3);
  return causes.length;
}`,
    );
    writeFileSync(
      join(app, 'consumer-cjs.cts'),
      `import { analyze, type RootCauseResult } from '@agentix-e/micro-kinetic';

export async function rank(graph: never, metrics: never): Promise<readonly RootCauseResult[]> {
  return analyze(graph, metrics, 3);
}`,
    );

    const compilerOptions = {
      module: 'node16',
      moduleResolution: 'node16',
      target: 'es2022',
      strict: true,
      noEmit: true,
      skipLibCheck: false,
      types: ['node'],
    };
    writeFileSync(
      join(app, 'tsconfig.esm.json'),
      JSON.stringify({ compilerOptions, include: ['consumer.ts'] }, null, 2),
    );
    writeFileSync(
      join(app, 'tsconfig.cjs.json'),
      JSON.stringify({ compilerOptions, include: ['consumer-cjs.cts'] }, null, 2),
    );
  });

  it('runs the engine from an ES module', () => {
    const script = join(app, 'esm.mjs');
    writeFileSync(
      script,
      `import { analyze, GaussianProcess, FileSystemStore, BrowserStore, RemoteStore, DEFAULT_EMBEDDING_RETRY_CONFIG } from '@agentix-e/micro-kinetic';
${FIXTURE}
const causes = await analyze(graph, metrics, 3);
console.log(JSON.stringify({
  rank1: causes[0].serviceId,
  classes: [GaussianProcess, FileSystemStore, BrowserStore, RemoteStore].every((c) => typeof c === 'function'),
  attempts: DEFAULT_EMBEDDING_RETRY_CONFIG.maxAttempts,
}));`,
    );

    const output = JSON.parse(run(process.execPath, [script], app).trim().split('\n').at(-1)!);

    // `db` is the only service whose series moves, and the engine must say so through the published build.
    expect(output).toEqual({ rank1: 'db', classes: true, attempts: 3 });
  });

  it('runs the engine from a CommonJS module', () => {
    const script = join(app, 'cjs.cjs');
    writeFileSync(
      script,
      `const { analyze, GaussianProcess, FileSystemStore, DEFAULT_LLM_RETRY_CONFIG } = require('@agentix-e/micro-kinetic');
${FIXTURE}
analyze(graph, metrics, 3).then((causes) => {
  console.log(JSON.stringify({
    rank1: causes[0].serviceId,
    classes: [GaussianProcess, FileSystemStore].every((c) => typeof c === 'function'),
    retries: DEFAULT_LLM_RETRY_CONFIG.maxRetries,
  }));
});`,
    );

    const output = JSON.parse(run(process.execPath, [script], app).trim().split('\n').at(-1)!);

    expect(output).toEqual({ rank1: 'db', classes: true, retries: 3 });
  });

  it('type-checks as an ES module under `node16`', () => {
    expect(() => run(process.execPath, [TSC, '-p', 'tsconfig.esm.json'], app)).not.toThrow();
  });

  it('type-checks as a CommonJS module — the case `index.d.cts` exists for', () => {
    // Before the manifest carried per-condition types, this resolved `index.d.ts` — an ES module declaration
    // — and tsc answered `TS1479: The current file is a CommonJS module whose imports will produce 'require'
    // calls; however, the referenced file is an ECMAScript module`. Runtime worked; types did not.
    const output = run(process.execPath, [TSC, '-p', 'tsconfig.cjs.json'], app);

    expect(output.trim()).toBe('');
  });
});
