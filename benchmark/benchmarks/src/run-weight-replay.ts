/**
 * Replay a recorded arm under a weight vector it was not dispatched with.
 *
 * Usage:
 *   pnpm exec tsx benchmarks/src/run-weight-replay.ts <terms-dump.ndjson>... \
 *     [--set term=weight]... [--gate <margin>] [--jurisdiction tail|everywhere]
 *
 * Every dump is replayed twice: once at the configuration the artifact recorded (the control) and once under the
 * overrides. The control is not decoration — it says how many of the arm's own cases this arithmetic reproduces,
 * which is the denominator the deltas are allowed to be read against.
 *
 * @module benchmarks/run-weight-replay
 */

import { readFileSync } from 'node:fs';

import { parseTermsDump, type ParsedTermCase } from './terms-dump.js';
import {
  REPLAY_JURISDICTIONS,
  formatReplayBands,
  formatReplayReport,
  replayBands,
  replaySuite,
  type ReplayJurisdiction,
  type ReplayOverrides,
} from './weight-replay.js';

/** Parses `--set name=value` into the weight map, refusing anything that is not one. */
function weightOf(spec: string): { readonly name: string; readonly value: number } {
  const at = spec.indexOf('=');
  if (at <= 0) throw new Error(`--set expects term=weight, got ${spec}`);
  const name = spec.slice(0, at);
  const value = Number(spec.slice(at + 1));
  if (!Number.isFinite(value)) throw new Error(`--set ${name} carries a non-finite weight`);
  return { name, value };
}

/** Reads the command line, refusing an unknown flag rather than ignoring it. */
function parseArgs(argv: readonly string[]): {
  readonly dumps: readonly string[];
  readonly overrides: ReplayOverrides;
} {
  const dumps: string[] = [];
  const weights: Record<string, number> = {};
  let gate: number | undefined;
  let jurisdiction: ReplayJurisdiction | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    if (arg === '--set') {
      const next = argv[++index];
      if (next === undefined) throw new Error('--set needs a value');
      const { name, value } = weightOf(next);
      weights[name] = value;
    } else if (arg === '--gate') {
      const next = argv[++index];
      if (next === undefined) throw new Error('--gate needs a value');
      gate = Number(next);
      if (!Number.isFinite(gate) || gate < 0) throw new Error(`--gate is not a margin: ${next}`);
    } else if (arg === '--jurisdiction') {
      const next = argv[++index];
      if (next === undefined) throw new Error('--jurisdiction needs a value');
      if (!(REPLAY_JURISDICTIONS as readonly string[]).includes(next)) {
        throw new Error(
          `--jurisdiction must be one of ${REPLAY_JURISDICTIONS.join(', ')}, got ${next}`,
        );
      }
      jurisdiction = next as ReplayJurisdiction;
    } else if (arg.startsWith('--')) {
      throw new Error(`unknown flag ${arg}`);
    } else {
      dumps.push(arg);
    }
  }
  if (dumps.length === 0) throw new Error('no terms dump named');
  const overrides: ReplayOverrides = {
    ...(Object.keys(weights).length === 0 ? {} : { weights }),
    ...(gate === undefined ? {} : { labelPriorGate: gate }),
    ...(jurisdiction === undefined ? {} : { labelPriorJurisdiction: jurisdiction }),
  };
  return { dumps, overrides };
}

const { dumps, overrides } = parseArgs(process.argv.slice(2));
if (Object.keys(overrides).length === 0) {
  throw new Error('nothing to replay: name at least one of --set, --gate or --jurisdiction');
}
console.log(`overrides: ${JSON.stringify(overrides)}`);
let controlCases = 0;
let controlCorrect = 0;
let armCorrect = 0;
const allCases: ParsedTermCase[] = [];
for (const path of dumps) {
  const cases = parseTermsDump(readFileSync(path, 'utf8'));
  const control = replaySuite(cases, {});
  const arm = replaySuite(cases, overrides);
  console.log(formatReplayReport(`control ${path}`, control));
  console.log(formatReplayReport(`arm     ${path}`, arm));
  controlCases += control.cases;
  controlCorrect += control.correct;
  armCorrect += arm.correct;
  allCases.push(...cases);
}
console.log(
  formatReplayReport('control, all dumps', {
    cases: controlCases,
    correct: controlCorrect,
    diverged: 0,
  }),
);
console.log(
  formatReplayReport('arm, all dumps', {
    cases: controlCases,
    correct: armCorrect,
    diverged: 0,
  }),
);
// WHERE the arm acts, not only by how much. A net is a sum over two populations that want opposite treatment, and
// the separation the control configuration left is the observable that tells them apart — which is the whole
// question a jurisdiction asks. The band is read from the CONTROL, so the table describes the cases as the engine
// met them rather than as the arm arranged them.
console.log(
  'band table — the cases partitioned by the separation the CONTROL configuration left, with the',
);
console.log(
  'arm read inside each band. `fixed` is control-wrong → arm-right, `broken` the converse; a band',
);
console.log(
  'that carries both is a band the arm trades inside, and a band that carries only one is where its',
);
console.log('leverage lives.');
for (const line of formatReplayBands(replayBands(allCases, overrides))) console.log(line);
