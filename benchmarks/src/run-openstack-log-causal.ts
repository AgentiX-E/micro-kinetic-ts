/**
 * Reproducible evaluator for the deterministic OpenStack log causal ranker (a previous revision).
 *
 * Reads an exported OpenStack-RCA-Bench corpus JSON (`[{id, true, scenario, logs}, ...]`) and scores
 * `rankRootCause` against the injection ground truth with the benchmark's own `_check_correct`
 * normalisation. The corpus is NOT committed (80 MB of journald logs); it is exported locally from
 * the Zenodo 20136820 v2 artifact, whose md5 and provenance are recorded in the progress document.
 *
 * The ground-truth `true` field is used ONLY here in the evaluator, never inside the ranker. This
 * separation is the whole measurement: a ranker that saw the answer would score the label, not the log.
 *
 * Usage: pnpm exec tsx benchmarks/src/run-openstack-log-causal.ts <corpus.json>
 *
 * @module benchmarks/run-openstack-log-causal
 */
import { readFileSync } from 'node:fs';

import { rankRootCause } from './openstack-log-causal.js';

/** One exported incident. `logs` is the recursive text of `raw_logs.json.gz`. */
export interface Incident {
  readonly id: string;
  readonly true: string;
  readonly scenario: string;
  readonly logs: string;
}

/**
 * Verbatim mirror of the benchmark's `_check_correct` (evaluate.py:413-424), so our score is the
 * published score and not a friendlier variant. A previous revision fixed a latent divergence here:
 * the published code normalises `-`→`_`, which makes its third "ceph-osd" clause unreachable
 * (`"ceph-osd"` cannot occur once every hyphen is an underscore). Our previous version normalised
 * the other way (`_`→`-`) and kept that clause live, so `ceph-osd-0` vs `ceph-osd-2` scored true
 * here but false in the benchmark. No shipped case exercised the gap (verified: 59/64 unchanged),
 * but a faithful oracle must reproduce the published behaviour exactly. The clause is retained
 * with the published spelling purely to document that parity; it is dead for the same reason it
 * is dead upstream and must NOT be "corrected" here.
 *
 * A previous revision fixed a second fidelity BUG: Python `len()` counts Unicode CODE POINTS, but this
 * function had used JavaScript `s.length` (UTF-16 CODE UNITS) for the `abs(len) <= 5` test. For a
 * non-BMP character they differ (😀 is 1 code point but 2 code units), so on such an input our
 * verdict diverged from the benchmark's. The length is now a code-point count, verified against
 * 28 labels captured by executing the official source and 3 non-BMP differential cases.
 */
/** Python `len()` semantics: count Unicode code points, not UTF-16 code units. */
const codePointLength = (s: string): number => [...s].length;

export function isCorrect(predicted: string, truth: string): boolean {
  const norm = (s: string) =>
    s
      .toLowerCase()
      .replace(/-/g, '_')
      .replace(/\.service/g, '');
  const p = norm(predicted);
  const t = norm(truth);
  if (p === t) return true;
  if ((t.includes(p) || p.includes(t)) && Math.abs(codePointLength(p) - codePointLength(t)) <= 5)
    return true;
  if (p.includes('ceph-osd') && t.includes('ceph-osd')) return true;
  return false;
}

/** Score the whole corpus; returns the accuracy and the per-case detail. */
export function evaluateCorpus(corpus: readonly Incident[]): {
  readonly correct: number;
  readonly total: number;
  readonly accuracy: number;
  readonly byScenario: Readonly<Record<string, { correct: number; total: number }>>;
  readonly wrong: readonly { id: string; truth: string; predicted: string; scenario: string }[];
} {
  let correct = 0;
  const byScenario: Record<string, { correct: number; total: number }> = {};
  const wrong: { id: string; truth: string; predicted: string; scenario: string }[] = [];

  for (const c of corpus) {
    const result = rankRootCause(c.logs.split('\n'));
    const hit = isCorrect(result.service, c.true);
    const s = c.scenario || 'unknown';
    byScenario[s] ??= { correct: 0, total: 0 };
    byScenario[s].total += 1;
    if (hit) {
      correct += 1;
      byScenario[s].correct += 1;
    } else {
      wrong.push({ id: c.id, truth: c.true, predicted: result.service, scenario: s });
    }
  }

  return {
    correct,
    total: corpus.length,
    accuracy: corpus.length === 0 ? 0 : correct / corpus.length,
    byScenario,
    wrong,
  };
}

/** Render an evaluation as the deterministic report lines the CLI prints. Pure, so it is testable. */
export function formatReport(r: ReturnType<typeof evaluateCorpus>): string[] {
  const lines = [`CAUSAL RANKER: ${r.correct}/${r.total} = ${(100 * r.accuracy).toFixed(1)} %`];
  for (const [s, v] of Object.entries(r.byScenario)) {
    lines.push(`  ${s}: ${v.correct}/${v.total}`);
  }
  lines.push(`wrong: ${r.wrong.length}`);
  for (const w of r.wrong) {
    lines.push(`  ${w.id}: ${w.truth} -> ${w.predicted} (${w.scenario})`);
  }
  return lines;
}

/** Read a corpus file and return its report lines. Everything but the argv guard, so it is testable with a real file. */
export function runCorpus(path: string): string[] {
  const corpus = JSON.parse(readFileSync(path, 'utf8')) as Incident[];
  return formatReport(evaluateCorpus(corpus));
}

function main(): void {
  const path = process.argv[2];
  if (path === undefined) {
    console.error('usage: run-openstack-log-causal.ts <corpus.json>');
    process.exit(2);
  }
  for (const line of runCorpus(path)) console.log(line);
}

if (process.argv[1]?.endsWith('run-openstack-log-causal.ts')) main();
