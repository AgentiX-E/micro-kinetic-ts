/**
 * Double-run verification and the `check:contract` gate.
 *
 * @module __tests__/unit/scoring-contract-verify-cli
 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { verifyScoringContract as verifyFromBarrel } from '../../index.js';
import { runScoringContractCli } from '../../scoring-contract/cli.js';
import { canonicalJson } from '../../scoring-contract/digest.js';
import { ScoringContractError } from '../../scoring-contract/schema.js';
import { verifyScoringContract } from '../../scoring-contract/verify.js';

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const FIXTURE = join(ROOT, 'fixtures', 'scoring-contract.v1.json');

function fixture(): Record<string, any> {
  return JSON.parse(readFileSync(FIXTURE, 'utf8'));
}

async function cli(args: readonly string[], cwd: string) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runScoringContractCli(args, cwd, {
    out: (line) => out.push(line),
    err: (line) => err.push(line),
  });
  return { code, out, err };
}

describe('verifyScoringContract', () => {
  it('accepts the shipped fixture with a stable digest and every threshold green', async () => {
    const verdict = await verifyScoringContract(fixture(), { root: ROOT });
    expect(verdict.accepted).toBe(true);
    expect(verdict.byteIdentical).toBe(true);
    expect(verdict.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(verdict.failures).toEqual([]);
    expect(verdict.thresholds).toHaveLength(10);
    expect(verdict.thresholds.every((row) => row.accepted)).toBe(true);
    expect(verdict.evidence.schemaVersion).toBe('scoring-evidence/v1');
    expect(verdict.evidence.contractVersion).toBe('scoring-contract/v1');
    expect(verdict.evidence.determinism.digest).toBe(verdict.digest);

    const again = await verifyScoringContract(fixture(), { root: ROOT });
    expect(again.digest).toBe(verdict.digest);

    // The public barrel re-exports the same function.
    const viaBarrel = await verifyFromBarrel(fixture(), { root: ROOT });
    expect(viaBarrel.digest).toBe(verdict.digest);
  }, 30_000);

  it('refuses a malformed document with the typed contract error', async () => {
    await expect(verifyScoringContract({}, { root: ROOT })).rejects.toBeInstanceOf(
      ScoringContractError,
    );
  }, 30_000);

  it('fails the gate when a probe order or score pin disagrees, naming probe and threshold', async () => {
    const document = fixture();
    const probe = document['probes'][0];
    probe.expected.order = ['payment', 'postgres'];
    probe.expected.scores = { postgres: 0.1 };
    const verdict = await verifyScoringContract(document, { root: ROOT });
    expect(verdict.accepted).toBe(false);
    expect(verdict.byteIdentical).toBe(true);
    expect(verdict.evidence.observations.probes[0]!.accepted).toBe(false);
    expect(verdict.failures.some((line) => line.includes('threshold probe.acceptanceRate'))).toBe(
      true,
    );
    expect(verdict.failures.some((line) => line.includes('threshold probe.orderMatchRate'))).toBe(
      true,
    );
    expect(verdict.failures.some((line) => line.includes('threshold probe.scoresWithinRate'))).toBe(
      true,
    );
    expect(verdict.failures.some((line) => line.startsWith('probe public-regression-acute:'))).toBe(
      true,
    );
  }, 30_000);

  it('fails the gate and names host-boundary violations when the scanned tree imports host modules', async () => {
    const root = mkdtempSync(join(tmpdir(), 'scoring-contract-host-'));
    try {
      mkdirSync(join(root, 'src', 'tree'), { recursive: true });
      writeFileSync(join(root, 'src', 'tree', 'bad.ts'), "import fs from 'fs';\n", 'utf8');
      const document = fixture();
      document['probes'] = [
        {
          id: 'flat-only',
          description: 'one flat probe',
          scenario: 'acute',
          topK: 4,
          input: document['probes'][2].input,
          expected: { order: [] },
        },
      ];
      const verdict = await verifyScoringContract(document, { root });
      expect(verdict.accepted).toBe(false);
      expect(
        verdict.failures.some((line) => line.includes('threshold hostBoundary.violations')),
      ).toBe(true);
      expect(
        verdict.failures.some((line) =>
          line.startsWith('hostBoundary src/tree/bad.ts: host-module:'),
        ),
      ).toBe(true);
      expect(
        verdict.failures.some((line) => line.includes('threshold hostBoundary.scannedFiles')),
      ).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 30_000);
});

describe('runScoringContractCli', () => {
  it('prints usage for --help and rejects unknown arguments or missing values', async () => {
    const help = await cli(['--help'], ROOT);
    expect(help.code).toBe(0);
    expect(help.out[0]).toContain('Usage: check-scoring-contract');

    const unknown = await cli(['--nope'], ROOT);
    expect(unknown.code).toBe(2);
    expect(unknown.err[0]).toContain("unknown argument '--nope'");
    expect(unknown.err[1]).toContain('Usage: check-scoring-contract');

    for (const flag of ['--contract', '--root', '--evidence']) {
      const missing = await cli([flag], ROOT);
      expect(missing.code).toBe(2);
      expect(missing.err[0]).toContain(`missing value for ${flag}`);
    }
    const flagLookingValue = await cli(['--root', '--help'], ROOT);
    expect(flagLookingValue.code).toBe(2);
    expect(flagLookingValue.err[0]).toBe('scoring-contract: missing value for --root');
  });

  it('returns 2 when the contract cannot be read, parsed or validated', async () => {
    const missing = await cli(['--contract', 'does-not-exist.json'], ROOT);
    expect(missing.code).toBe(2);
    expect(missing.err[0]).toContain('cannot read does-not-exist.json');

    const root = mkdtempSync(join(tmpdir(), 'scoring-contract-cli-'));
    try {
      writeFileSync(join(root, 'broken.json'), '{', 'utf8');
      const broken = await cli(['--contract', 'broken.json'], root);
      expect(broken.code).toBe(2);
      expect(broken.err[0]).toContain('cannot read broken.json');

      writeFileSync(join(root, 'schema.json'), '{"schemaVersion":"v0"}', 'utf8');
      const schema = await cli(['--contract', 'schema.json'], root);
      expect(schema.code).toBe(2);
      expect(schema.err[0]).toContain('scoring contract: schemaVersion must be');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('passes on the shipped fixture, writes canonical evidence and reports every threshold', async () => {
    const root = mkdtempSync(join(tmpdir(), 'scoring-contract-pass-'));
    try {
      const evidence = join(root, 'nested', 'evidence.json');
      const result = await cli(
        ['--contract', FIXTURE, '--root', ROOT, '--evidence', evidence],
        root,
      );
      expect(result.code).toBe(0);
      expect(result.err).toEqual([]);
      expect(result.out[0]).toBe('scoring-contract: ok');
      expect(result.out[1]).toContain('(byte-identical=true)');
      expect(result.out).toContain('probes: 3/3');
      expect(result.out).toContain('boundary: 14/14');
      expect(result.out.some((line) => line.includes('hostBoundary.violations'))).toBe(true);
      expect(result.out.join('\n')).not.toContain(root);

      const written = readFileSync(evidence, 'utf8');
      expect(written.endsWith('\n')).toBe(true);
      const parsed = JSON.parse(written) as unknown;
      expect(canonicalJson(parsed)).toBe(written.trimEnd());
      expect(written).not.toContain(ROOT);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 30_000);

  it('exits 1 with threshold and probe diagnostics and still writes evidence on a failing contract', async () => {
    const root = mkdtempSync(join(tmpdir(), 'scoring-contract-fail-'));
    try {
      const document = fixture();
      document.probes = [
        {
          id: 'wrong-order',
          description: 'expects the wrong ranking',
          scenario: 'acute',
          topK: 4,
          input: document.probes[2].input,
          expected: { order: ['ghost'] },
        },
      ];
      const contractPath = join(root, 'contract.json');
      writeFileSync(contractPath, JSON.stringify(document), 'utf8');
      const evidence = join(root, 'evidence.json');
      const result = await cli(
        ['--contract', 'contract.json', '--root', ROOT, '--evidence', evidence],
        root,
      );
      expect(result.code).toBe(1);
      expect(result.err[0]).toBe('scoring-contract: FAILED');
      expect(result.err.some((line) => line.includes('threshold probe.orderMatchRate'))).toBe(true);
      expect(result.err.some((line) => line.includes('probe wrong-order:'))).toBe(true);
      expect(result.out).toContain('probes: 0/1');
      expect(readFileSync(evidence, 'utf8')).toContain('"wrong-order"');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 30_000);
});
