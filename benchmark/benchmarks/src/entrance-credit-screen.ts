/**
 * The entrance-credit feature screen: can an inference-time telemetry feature separate a correct entrance
 * credit from a misattributed one?
 *
 * ## The question
 *
 * On the FSE'26 panel the recorded head carries the entrance credit `fanout` (and usually the per-edge
 * latency credit `lat`) in 77 cases: 68 of them the entry IS the accepted root, 9 of them the entry is a
 * victim and the accepted root is downstream. The 549 absolute-cap screen closed the question "is the credit
 * too large"; this screen asks the other one: "is the credit wrong precisely where an inference-time
 * feature says the entry is a relay or a victim?".
 *
 * ## What the screen reads
 *
 * A case list carrying each candidate's recorded score and its positive `fanout` and `lat` contributions,
 * the case's accepted answers, and per-case numeric features computed from the case's own telemetry. An arm
 * names a feature, a direction, a threshold and a scope: when the feature crosses the threshold, the entrance
 * candidate (the candidate carrying `fanout > 0`) loses its `fanout` credit (`scope: 'fanout'`) or its
 * `fanout` and positive `lat` credit (`scope: 'entrance'`). The armed ranking is the modified score
 * descending, service id ascending.
 *
 * ## Two baselines, deliberately both reported
 *
 * The recorded array order of a terms dump is the PUBLISHED order (it passes through the label prior's head
 * pin); a score re-sort is not that order. The 549 near-tie probe showed the two baselines can disagree in
 * sign, so this module reports the recorded-order reading beside the re-sort reading and the arms are read
 * against the re-sort, as the pre-registration fixes.
 *
 * @module benchmarks/entrance-credit-screen
 */

/** The telemetry features an arm can gate on. */
export type EntranceFeature = 'outToIn' | 'otherOutToIn' | 'serverRatio';

/** The features every grid reads. */
export const ENTRANCE_FEATURES: readonly EntranceFeature[] = [
  'outToIn',
  'otherOutToIn',
  'serverRatio',
];

/** Whether an arm fires above or below its threshold. */
export type GateDirection = 'above' | 'below';

/** Which credits an arm removes when it fires. */
export type EntranceScope = 'fanout' | 'entrance';

/** One candidate and the recorded contributions the screen reads. */
export interface EntranceCandidate {
  readonly service: string;
  /** The recorded score (fusion score) the screen adjusts. */
  readonly score: number;
  /** The candidate's `fanout` contribution (`w·slope`), signed as recorded. */
  readonly fanout: number;
  /** The candidate's `lat` contribution (`w·slope`), signed as recorded. */
  readonly lat: number;
}

/** One case's accepted answers, recorded (published) candidate order and features. */
export interface EntranceCase {
  readonly datapack: string;
  readonly accepted: readonly string[];
  /** In the recorded (published) order, best first. */
  readonly candidates: readonly EntranceCandidate[];
  /** Telemetry features; an absent feature never fires a gate. */
  readonly features: Partial<Record<EntranceFeature, number>>;
}

/** One arm: a feature, direction, threshold and scope. */
export interface EntranceArm {
  readonly feature: EntranceFeature;
  readonly direction: GateDirection;
  readonly threshold: number;
  readonly scope: EntranceScope;
}

/** One arm's reading over the cases it was handed. */
export interface EntranceReading {
  /** Cases handed to the screen. */
  readonly cases: number;
  /** Cases with at least one candidate. */
  readonly scored: number;
  /** Cases where the gate fired and changed at least one candidate's score. */
  readonly reach: number;
  /** Cases whose first candidate is accepted after the arm. */
  readonly top1: number;
  /** Cases whose first three candidates include an accepted one. */
  readonly top3: number;
  /** Cases whose first five candidates include an accepted one. */
  readonly top5: number;
  /** Cases the arm fixed (`top1` gained over the re-sort baseline). */
  readonly gains: number;
  /** Cases the arm broke (`top1` lost against the re-sort baseline). */
  readonly losses: number;
  /** Cases whose head candidate changed, in either direction. */
  readonly moved: number;
}

/** One row of the grid: the arm and its reading. */
export interface EntranceRow {
  readonly arm: EntranceArm;
  /** Stable label for tables and logs. */
  readonly label: string;
  readonly reading: EntranceReading;
}

/** Whether an arm's gate fires on a case's features. */
export function gateFires(
  features: Partial<Record<EntranceFeature, number>>,
  arm: EntranceArm,
): boolean {
  const value = features[arm.feature];
  if (value === undefined || !Number.isFinite(value)) return false;
  return arm.direction === 'above' ? value >= arm.threshold : value <= arm.threshold;
}

/**
 * The credit an arm removes from one candidate.
 *
 * @param candidate - The candidate.
 * @param scope - The arm's scope.
 * @returns `fanout` (only for a candidate carrying a positive `fanout`, i.e. the entrance) plus, under
 *   `'entrance'`, its positive `lat` credit; zero for a candidate without an entrance credit.
 */
export function entranceDebit(candidate: EntranceCandidate, scope: EntranceScope): number {
  if (!(candidate.fanout > 0)) return 0;
  if (scope === 'fanout') return candidate.fanout;
  return candidate.fanout + Math.max(0, candidate.lat);
}

/** One scored candidate while the screen sorts. */
interface RankedCandidate {
  readonly service: string;
  readonly score: number;
}

/** Score descending, then service id ascending; equal ids compare equal. */
function compareRankedCandidates(a: RankedCandidate, b: RankedCandidate): number {
  if (a.score !== b.score) return b.score - a.score;
  return a.service < b.service ? -1 : a.service > b.service ? 1 : 0;
}

/**
 * Re-rank a case's candidates with an entrance gate applied.
 *
 * @param candidates - The case's recorded candidates.
 * @param features - The case's telemetry features.
 * @param arm - The arm, or `undefined` for the weight-0 re-sort.
 * @returns The candidate services in the order the armed ranking produces.
 */
export function rankWithEntranceGate(
  candidates: readonly EntranceCandidate[],
  features: Partial<Record<EntranceFeature, number>>,
  arm: EntranceArm | undefined,
): readonly string[] {
  const fires = arm !== undefined && gateFires(features, arm);
  const ranked: RankedCandidate[] = candidates.map((candidate) => ({
    service: candidate.service,
    score: fires ? candidate.score - entranceDebit(candidate, arm.scope) : candidate.score,
  }));
  ranked.sort(compareRankedCandidates);
  return ranked.map((entry) => entry.service);
}

/** Whether any of the first `k` services is an accepted answer. */
function hitWithin(order: readonly string[], accepted: readonly string[], k: number): boolean {
  return order.slice(0, k).some((service) => accepted.includes(service));
}

/**
 * Run one arm over a case list.
 *
 * @param cases - The cases to score.
 * @param arm - The arm, or `undefined` for the baseline re-sort.
 * @returns The arm's counts; gains and losses are against the re-sort baseline of the same cases.
 */
export function screenEntrance(
  cases: readonly EntranceCase[],
  arm: EntranceArm | undefined,
): EntranceReading {
  let scored = 0;
  let reach = 0;
  let top1 = 0;
  let top3 = 0;
  let top5 = 0;
  let gains = 0;
  let losses = 0;
  let moved = 0;
  for (const one of cases) {
    if (one.candidates.length === 0) continue;
    scored++;
    if (
      arm !== undefined &&
      gateFires(one.features, arm) &&
      one.candidates.some((candidate) => entranceDebit(candidate, arm.scope) > 0)
    ) {
      reach++;
    }
    const base = rankWithEntranceGate(one.candidates, one.features, undefined);
    const armed =
      arm === undefined ? base : rankWithEntranceGate(one.candidates, one.features, arm);
    const baseHit = hitWithin(base, one.accepted, 1);
    const armedHit = hitWithin(armed, one.accepted, 1);
    if (armedHit) top1++;
    if (hitWithin(armed, one.accepted, 3)) top3++;
    if (hitWithin(armed, one.accepted, 5)) top5++;
    if (armedHit && !baseHit) gains++;
    if (!armedHit && baseHit) losses++;
    if (base[0] !== armed[0]) moved++;
  }
  return { cases: cases.length, scored, reach, top1, top3, top5, gains, losses, moved };
}

/**
 * The recorded (published) order's reading: the array order is the published order, not a score sort.
 *
 * @param cases - The cases to read.
 * @returns The counts of the recorded order.
 */
export function screenPublished(cases: readonly EntranceCase[]): EntranceReading {
  let scored = 0;
  let top1 = 0;
  let top3 = 0;
  let top5 = 0;
  for (const one of cases) {
    if (one.candidates.length === 0) continue;
    scored++;
    const order = one.candidates.map((candidate) => candidate.service);
    if (hitWithin(order, one.accepted, 1)) top1++;
    if (hitWithin(order, one.accepted, 3)) top3++;
    if (hitWithin(order, one.accepted, 5)) top5++;
  }
  return { cases: cases.length, scored, reach: 0, top1, top3, top5, gains: 0, losses: 0, moved: 0 };
}

/** A stable label for an arm. */
export function entranceArmLabel(arm: EntranceArm): string {
  return `${arm.feature}:${arm.direction}:${arm.threshold}:${arm.scope}`;
}

/** The thresholds per feature the grid reads, with their direction. */
const FEATURE_THRESHOLDS: Readonly<
  Record<EntranceFeature, readonly { direction: GateDirection; threshold: number }[]>
> = {
  outToIn: [
    { direction: 'above', threshold: 0.5 },
    { direction: 'above', threshold: 1 },
    { direction: 'above', threshold: 2 },
    { direction: 'above', threshold: 4 },
  ],
  otherOutToIn: [
    { direction: 'above', threshold: 0.05 },
    { direction: 'above', threshold: 0.1 },
    { direction: 'above', threshold: 0.2 },
    { direction: 'above', threshold: 0.5 },
  ],
  serverRatio: [
    { direction: 'above', threshold: 3 },
    { direction: 'above', threshold: 6 },
    { direction: 'above', threshold: 10 },
    { direction: 'below', threshold: 2 },
  ],
};

/** The scopes every grid reads. */
export const ENTRANCE_SCOPES: readonly EntranceScope[] = ['fanout', 'entrance'];

/** Every arm the grid reads: each feature's thresholds, both scopes. */
export function entranceArms(): readonly EntranceArm[] {
  const arms: EntranceArm[] = [];
  for (const feature of ENTRANCE_FEATURES) {
    for (const { direction, threshold } of FEATURE_THRESHOLDS[feature]) {
      for (const scope of ENTRANCE_SCOPES) {
        arms.push({ feature, direction, threshold, scope });
      }
    }
  }
  return arms;
}

/**
 * Run the whole grid: every arm, plus the baseline re-sort the gains are read against.
 *
 * @param cases - The cases to score.
 * @param arms - The arms to sweep.
 * @returns The baseline reading and the rows in the arms' order.
 */
export function screenEntranceGrid(
  cases: readonly EntranceCase[],
  arms: readonly EntranceArm[] = entranceArms(),
): { readonly baseline: EntranceReading; readonly rows: readonly EntranceRow[] } {
  const baseline = screenEntrance(cases, undefined);
  const rows: EntranceRow[] = arms.map((arm) => ({
    arm,
    label: entranceArmLabel(arm),
    reading: screenEntrance(cases, arm),
  }));
  return { baseline, rows };
}
