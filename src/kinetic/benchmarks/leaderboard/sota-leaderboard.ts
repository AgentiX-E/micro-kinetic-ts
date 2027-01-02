/**
 * SOTA leaderboard — the single source of truth for Micro-Kinetic's RCAEval
 * positioning, with mandatory provenance and integrity validation.
 *
 * Why this module exists: the project's earlier "1.84× academic SOTA" headline
 * was a strawman produced by dividing our 77.4% by a third-party nofire.ai
 * figure for GALA (42%), which (a) mixed cross-paper numbers and (b) missed the
 * 2025–2026 non-LLM frontier (PRISM 68%, the RCAEval author's own method).
 *
 * This module encodes the corrected, defensible position as data *and* as a set
 * of guards that make dishonest cross-cohort comparison impossible at compile
 * time and fail loudly at runtime:
 *
 *   - Every entry carries a {@link Provenance}: either `ours-measured` (with the
 *     reproducing commit) or `published` (with an arXiv id / DOI). No number is
 *     claimed without a source.
 *   - `validateLeaderboard` enforces range, provenance completeness, and
 *     duplicate-free uniqueness.
 *   - `requireComparable` / `marginTo` refuse to compare entries from different
 *     cohorts, metrics, or systems — the exact cross-paper comparison that
 *     produced the strawman.
 *
 * The canonical data mirrors the sota-comparison benchmark note (v3). When a benchmark
 * readback changes a cell, update {@link createSotaLeaderboard} here first; the
 * doc and any paper are then regenerated from this table.
 *
 * @module benchmarks/leaderboard/sota-leaderboard
 */

// ── Types ─────────────────────────────────────────────────

/** Analysis paradigm of a root-cause method. */
export type Paradigm =
  | 'deterministic-causal'
  | 'graph-free-deterministic'
  | 'llm-agent'
  | 'causal-discovery'
  | 'multimodal';

/**
 * Comparison cohort. Entries from *different* cohorts are measured on different
 * case sets and must never be compared directly — the single largest source of
 * false "SOTA" claims in this field.
 */
export type Cohort =
  /** All 9 RCAEval subsets (735 cases), service-level Top-1. */
  | 'rcaeval-full'
  /** RCAEval RE2 Online-Boutique (90 cases), where the LLM agents report. */
  | 'rcaeval-re2-ob'
  /**
   * The 270-case RCAEval slice the 2026 agent literature reports: RE2-OnlineBoutique, RE2-SockShop and
   * RE3-TrainTicket, ninety each.
   *
   * Separate from {@link Cohort.rcaeval-full} because it is a THIRD of it, and separate from
   * {@link Cohort.rcaeval-re2-ob} because a figure averaged over three systems is not one system's figure. The
   * distinction exists because the most recent agent paper publishes exactly this population, and filing its
   * number under either neighbour would be the cross-cohort comparison this table's guards exist to refuse.
   */
  | 'rcaeval-three-system'
  /** Single-system / single-slice results (not comparable to the full benchmark). */
  | 'rcaeval-single-system'
  /** Non-RCAEval benchmarks (AIOPS-2022, TrainTicket, FSE'26, ORCA-bench). */
  | 'cross-benchmark'
  /**
   * The 500-case RCABench agent panel published by arXiv:2608.21310 (Follow-the-Trace artifact): the exact
   * 500 case ids of `data/rcabench/cases_500.txt`, a subset of the 1 422-case FSE'26 panel. Kept separate
   * from {@link Cohort.cross-benchmark} because a reading on a 500-case subset is not the 1 422-case row,
   * and comparing the two is exactly what {@link requireComparable} exists to refuse.
   */
  | 'rcabench-agent-panel';

/** Provenance for a result we measured in this repository. */
export interface OursMeasuredProvenance {
  readonly kind: 'ours-measured';
  /** Commit that reproduces the measurement (the golden baseline). */
  readonly commit: string;
  /** Harness that produced the number. */
  readonly harness: string;
}

/** Provenance for a result taken from a published source. */
export interface PublishedProvenance {
  readonly kind: 'published';
  /** Human-readable venue (e.g. "arXiv:2601.21359 (WWW'25)"). */
  readonly source: string;
  /** arXiv identifier, when the source is an arXiv paper. */
  readonly arxivId?: string;
  /** DOI, when the source is a DOI-registered artifact. */
  readonly doi?: string;
}

/** A provenance discriminator union. */
export type Provenance = OursMeasuredProvenance | PublishedProvenance;

/**
 * The per-case cost reading attached to a cell, so accuracy and spend are one record rather than two
 * footnotes. Every field is optional except the USD figure: a published arm that reports no token count
 * (or no round count) simply omits that field rather than filling in a zero it never measured.
 */
export interface CostReading {
  /** Published model spend per case, in USD. Zero for a deterministic row. */
  readonly usdPerCase: number;
  /** Published tokens per case, in thousands (input + output). */
  readonly ktokPerCase?: number;
  /** Published agent rounds per case, when the source reports them. */
  readonly roundsPerCase?: number;
}

/** A single leaderboard cell. */
export interface LeaderboardEntry {
  /** Method / system name. */
  readonly method: string;
  /** Analysis paradigm. */
  readonly paradigm: Paradigm;
  /** Result in [0, 1] (percentage ÷ 100). */
  readonly result: number;
  /** Cohort this cell belongs to (defines the comparable case set). */
  readonly cohort: Cohort;
  /** Evaluation metric (e.g. "Top-1", "AC@1", "Recall@1", "PR@1"). */
  readonly metric: string;
  /** System, when the cell is system-scoped (e.g. "SockShop"); undefined = all. */
  readonly system?: string;
  /** Suite, when the cell is suite-scoped (e.g. "RE2", "overall"). */
  readonly suite?: string;
  /** Free-form clarification (e.g. LLM backbone, sample size). */
  readonly note?: string;
  /** Per-case cost reading (USD, ktok, rounds), when the source reports it. */
  readonly cost?: CostReading;
  /** Mandatory provenance. */
  readonly provenance: Provenance;
}

/** The complete, immutable leaderboard. */
export interface LeaderboardTable {
  /** Schema version of this table. */
  readonly version: string;
  /** ISO-8601 timestamp of generation. */
  readonly generatedAt: string;
  /** All cells. */
  readonly entries: readonly LeaderboardEntry[];
}

// ── Constants ─────────────────────────────────────────────

/** Schema version of {@link LeaderboardTable}. */
export const SOTA_LEADERBOARD_VERSION = '1.1.0';

/**
 * Stable validation issue codes, exported so tests (and callers) can assert on
 * them without stringly-typed literals.
 */
export const VALIDATION_CODES = {
  /** `result` is outside the closed interval [0, 1]. */
  resultOutOfRange: 'RESULT_OUT_OF_RANGE',
  /** `result` is exactly 0 — a claim of "never correct", worth a human look. */
  zeroResult: 'ZERO_RESULT',
  /** `method` is empty or whitespace. */
  emptyMethod: 'EMPTY_METHOD',
  /** `ours-measured` provenance is missing a reproducing commit. */
  missingCommit: 'MISSING_COMMIT',
  /** `published` provenance has a blank source. */
  missingSource: 'MISSING_SOURCE',
  /** `published` provenance has no arXiv id and no DOI (venue-only cite). */
  missingCitationId: 'MISSING_CITATION_ID',
  /** A cost reading carries a negative or non-finite number. */
  invalidCost: 'INVALID_COST',
  /** Two cells share the same (method, cohort, metric, system, suite) key. */
  duplicateEntry: 'DUPLICATE_ENTRY',
} as const;

export type ValidationCode = (typeof VALIDATION_CODES)[keyof typeof VALIDATION_CODES];

// ── Type guards ───────────────────────────────────────────

/** Narrows a {@link Provenance} to {@link OursMeasuredProvenance}. */
export function isOursMeasured(provenance: Provenance): provenance is OursMeasuredProvenance {
  return provenance.kind === 'ours-measured';
}

/** Narrows a {@link Provenance} to {@link PublishedProvenance}. */
export function isPublished(provenance: Provenance): provenance is PublishedProvenance {
  return provenance.kind === 'published';
}

// ── Validation ────────────────────────────────────────────

/** Severity of a validation issue. */
export type ValidationSeverity = 'error' | 'warning';

/** A single validation finding. */
export interface ValidationIssue {
  readonly severity: ValidationSeverity;
  readonly code: ValidationCode;
  readonly message: string;
  /** The offending entry, when the issue is tied to a specific cell. */
  readonly entry?: LeaderboardEntry;
}

/** The result of validating a leaderboard table. */
export interface ValidationReport {
  /** True when there are no `error`-severity issues (warnings are allowed). */
  readonly valid: boolean;
  /** All issues, errors first then warnings, in encounter order. */
  readonly issues: readonly ValidationIssue[];
}

/** True when the string is empty or only whitespace. */
function isBlank(value: string): boolean {
  return value.trim().length === 0;
}

/** Build the uniqueness key for an entry. */
function entryKey(entry: LeaderboardEntry): string {
  const system = entry.system ?? '*';
  const suite = entry.suite ?? '*';
  return `${entry.method}\u0000${entry.cohort}\u0000${entry.metric}\u0000${system}\u0000${suite}`;
}

/**
 * Validate a leaderboard table for integrity.
 *
 * Checks (errors): result range, non-blank method, ours-measured commit,
 * published source (arXiv or DOI), duplicate cells. Checks (warning): a zero
 * result (a claim of "never correct" that merits a human look).
 *
 * @param table - The table to validate.
 * @returns A report whose `valid` is false iff any error-severity issue exists.
 */
export function validateLeaderboard(table: LeaderboardTable): ValidationReport {
  const issues: ValidationIssue[] = [];
  const seen = new Set<string>();

  for (const entry of table.entries) {
    if (isBlank(entry.method)) {
      issues.push({
        severity: 'error',
        code: VALIDATION_CODES.emptyMethod,
        message: 'entry has an empty method name',
        entry,
      });
    }

    if (!Number.isFinite(entry.result) || entry.result < 0 || entry.result > 1) {
      issues.push({
        severity: 'error',
        code: VALIDATION_CODES.resultOutOfRange,
        message: `result ${entry.result} for "${entry.method}" is outside [0, 1]`,
        entry,
      });
    } else if (entry.result === 0) {
      issues.push({
        severity: 'warning',
        code: VALIDATION_CODES.zeroResult,
        message: `"${entry.method}" claims a 0 result — confirm it is not a missing cell`,
        entry,
      });
    }

    if (isOursMeasured(entry.provenance)) {
      if (isBlank(entry.provenance.commit)) {
        issues.push({
          severity: 'error',
          code: VALIDATION_CODES.missingCommit,
          message: `"${entry.method}" is ours-measured but has no reproducing commit`,
          entry,
        });
      }
    } else {
      if (isBlank(entry.provenance.source)) {
        issues.push({
          severity: 'error',
          code: VALIDATION_CODES.missingSource,
          message: `"${entry.method}" is published but has a blank source`,
          entry,
        });
      }
      const hasId = entry.provenance.arxivId !== undefined || entry.provenance.doi !== undefined;
      if (!hasId) {
        issues.push({
          severity: 'warning',
          code: VALIDATION_CODES.missingCitationId,
          message: `"${entry.method}" is citeable by venue only (no arXiv id / DOI) — weak provenance`,
          entry,
        });
      }
    }

    if (entry.cost !== undefined) {
      const fields: readonly (readonly [string, number | undefined])[] = [
        ['usdPerCase', entry.cost.usdPerCase],
        ['ktokPerCase', entry.cost.ktokPerCase],
        ['roundsPerCase', entry.cost.roundsPerCase],
      ];
      for (const [field, value] of fields) {
        if (value === undefined) continue;
        if (!Number.isFinite(value) || value < 0) {
          issues.push({
            severity: 'error',
            code: VALIDATION_CODES.invalidCost,
            message: `cost reading for "${entry.method}" has an invalid ${field}: ${String(value)}`,
            entry,
          });
        }
      }
    }

    const key = entryKey(entry);
    if (seen.has(key)) {
      issues.push({
        severity: 'error',
        code: VALIDATION_CODES.duplicateEntry,
        message: `duplicate cell for "${entry.method}" (${entry.cohort}, ${entry.metric})`,
        entry,
      });
    }
    seen.add(key);
  }

  issues.sort((a, b) => {
    const rank = (s: ValidationSeverity): number => (s === 'error' ? 0 : 1);
    return rank(a.severity) - rank(b.severity);
  });

  return {
    valid: issues.every((issue) => issue.severity !== 'error'),
    issues,
  };
}

// ── Cohort scoping ────────────────────────────────────────

/**
 * Filter entries to a single cohort, optionally narrowed to one metric.
 *
 * This is the honest way to slice the leaderboard: never compare across cohorts.
 *
 * @param table - The table to filter.
 * @param cohort - The cohort to keep.
 * @param metric - Optional metric to further narrow (e.g. "Top-1").
 */
export function entriesByCohort(
  table: LeaderboardTable,
  cohort: Cohort,
  metric?: string,
): readonly LeaderboardEntry[] {
  return table.entries.filter(
    (entry) => entry.cohort === cohort && (metric === undefined || entry.metric === metric),
  );
}

// ── Comparison guard ──────────────────────────────────────

/**
 * Assert that two entries are comparable (same cohort, metric, and system) or
 * throw. This guard makes the strawman comparison — dividing an `rcaeval-full`
 * number by an `rcaeval-re2-ob` number — fail loudly.
 *
 * @throws {Error} When the entries are not comparable.
 */
export function requireComparable(a: LeaderboardEntry, b: LeaderboardEntry): void {
  if (a.cohort !== b.cohort) {
    throw new Error(
      `cannot compare "${a.method}" (${a.cohort}) with "${b.method}" (${b.cohort}): different cohorts`,
    );
  }
  if (a.metric !== b.metric) {
    throw new Error(
      `cannot compare "${a.method}" (${a.metric}) with "${b.method}" (${b.metric}): different metrics`,
    );
  }
  if (a.system !== b.system) {
    throw new Error(
      `cannot compare "${a.method}" (${a.system ?? 'all'}) with "${b.method}" (${
        b.system ?? 'all'
      }): different systems`,
    );
  }
}

/** A pairwise margin, expressed both as a ratio and a percentage-point gap. */
export interface EntryMargin {
  /** `a.result / b.result` (multiplicative margin). */
  readonly ratio: number;
  /** `(a.result - b.result) * 100` (additive margin in percentage points). */
  readonly ppGap: number;
}

/**
 * Compute the margin of `a` over `b` on a comparable basis.
 *
 * @throws {Error} When the entries are not comparable, or when `b.result` is 0
 *   (a ratio against a zero denominator is undefined).
 */
export function marginTo(a: LeaderboardEntry, b: LeaderboardEntry): EntryMargin {
  requireComparable(a, b);
  if (b.result === 0) {
    throw new Error(`cannot compute a margin against "${b.method}" with a zero result`);
  }
  return {
    ratio: a.result / b.result,
    ppGap: (a.result - b.result) * 100,
  };
}

// ── Canonical data ────────────────────────────────────────

/**
 * The commit the two cells below were measured on.
 *
 * It moved in a previous revision because the two cells had been LEFT at `80709c2` for far longer than the numbers did:
 * the standing document (the sota-comparison benchmark note) records `90.61 %` and `93.3 %` and this table recorded
 * `77.4 %` and `82.4 %`. The table is supposed to be the source of truth and the document a rendering of it, so
 * the stale side was the one a reader of the CODE would quote — twelve points low, in our own disfavour, on the
 * two cells every other entry in the file is positioned against.
 *
 * `35859548` is the revision of the push-triggered battery that reproduced `719/735` under the enrolled
 * `latencyMagnitudeWeight = 0.2` (battery `52408158513`, the previous revision re-anchor; docs the earlier record). The fractions
 * are written as divisions rather than as decimals so that the arithmetic is checkable at the definition instead
 * of at the rendering.
 */
const OUR_COMMIT = '35859548';

/** Micro-Kinetic's own cells, measured in this repository. */
function oursEntries(): readonly LeaderboardEntry[] {
  return [
    {
      method: 'Micro-Kinetic',
      paradigm: 'deterministic-causal',
      result: 719 / 735,
      cohort: 'rcaeval-full',
      metric: 'Top-1',
      suite: 'overall',
      note: '735 cases, all 9 subsets; deterministic, sub-second, zero API cost. 719/735, enrolled in a previous revision (the latency-magnitude term, docs the earlier record)',
      provenance: { kind: 'ours-measured', commit: OUR_COMMIT, harness: 'rcaeval-loader' },
    },
    {
      method: 'Micro-Kinetic',
      paradigm: 'deterministic-causal',
      result: 89 / 90,
      cohort: 'rcaeval-re2-ob',
      metric: 'AC@1',
      suite: 'RE2',
      system: 'OnlineBoutique',
      note: '90 cases; 89/90, the cell the channel-precedence guard took up by three cases',
      provenance: { kind: 'ours-measured', commit: OUR_COMMIT, harness: 'rcaeval-loader' },
    },
    {
      method: 'Micro-Kinetic',
      paradigm: 'deterministic-causal',
      result: 485 / 500,
      cohort: 'rcabench-agent-panel',
      metric: 'Acc@1',
      note: 'Same 500 case ids as the arXiv:2608.21310 Follow-the-Trace artifact (a subset of the 1 422-case panel); Top@3 490/500 (98.0 %), Top@5 494/500 (98.8 %), deterministic, zero model calls, zero tokens; default configuration, LLM/agent arm off',
      cost: { usdPerCase: 0, ktokPerCase: 0, roundsPerCase: 0 },
      provenance: { kind: 'ours-measured', commit: '970006ad', harness: 'fse26-leaderboard' },
    },
  ];
}

/**
 * Build the canonical SOTA leaderboard.
 *
 * All published cells below are taken from the primary sources cited in
 * The sota-comparison benchmark note (v3). This is the only place those numbers live in
 * code — regenerate the doc/paper from this table after any readback change.
 *
 * @param generatedAt - ISO-8601 generation timestamp (injected for determinism).
 * @returns A frozen {@link LeaderboardTable}.
 */
export function createSotaLeaderboard(generatedAt: string): LeaderboardTable {
  const entries: readonly LeaderboardEntry[] = [
    ...oursEntries(),

    // ── rcaeval-full (735 cases, Top-1) ───────────────────
    {
      method: 'PRISM',
      paradigm: 'graph-free-deterministic',
      result: 0.68,
      cohort: 'rcaeval-full',
      metric: 'Top-1',
      note: 'Graph-free internal/external property decomposition; Top-3 91%, Avg@5 87%; 8 ms/diagnosis',
      provenance: {
        kind: 'published',
        source: "Pham, 'Graph-Free Root Cause Analysis'",
        arxivId: '2601.21359',
      },
    },
    {
      method: 'BARO',
      paradigm: 'causal-discovery',
      result: 0.19,
      cohort: 'rcaeval-full',
      metric: 'Top-1',
      note: 'Best pre-LLM causal method; its often-quoted 0.69 is TT-RE2 Avg@5, not overall Top-1',
      provenance: {
        kind: 'published',
        source: "RCAEval (WWW'25) baseline",
        arxivId: '2412.17015',
      },
    },

    // ── rcaeval-re2-ob (90 cases, AC@1) ───────────────────
    //
    //   The strongest published LLM figure on these 90 cases is not an RCA system at all. `arXiv:2608.25661`
    //   reports a general-purpose coding agent with no RCA harness at 66.7 % A@1 on this exact slice, above every
    //   purpose-built agent below it — the paper's own finding, and the reason its authors argue the harness and
    //   not the agent is the thing to build.
    {
      method: 'Codex (Direct)',
      paradigm: 'llm-agent',
      result: 0.667,
      cohort: 'rcaeval-re2-ob',
      metric: 'AC@1',
      system: 'OnlineBoutique',
      note: 'GPT-5.5 driving a general agent with no RCA harness; A@3 83.3 %, Avg@3 95.0 %',
      provenance: { kind: 'published', source: 'Huang et al., OpsHarness', arxivId: '2608.25661' },
    },
    {
      method: 'RCLAgent (Qwen-3.6-Plus)',
      paradigm: 'llm-agent',
      result: 0.5667,
      cohort: 'rcaeval-re2-ob',
      metric: 'AC@1',
      system: 'OnlineBoutique',
      note: 'Multi-agent recursion-of-thought',
      provenance: { kind: 'published', source: 'Zhang et al. (PKU/Huawei)', arxivId: '2605.14866' },
    },
    {
      method: 'RCLAgent (Claude-3.5-Sonnet)',
      paradigm: 'llm-agent',
      result: 0.5231,
      cohort: 'rcaeval-re2-ob',
      metric: 'AC@1',
      system: 'OnlineBoutique',
      note: 'Multi-agent recursion-of-thought',
      provenance: { kind: 'published', source: 'Zhang et al. (PKU/Huawei)', arxivId: '2605.14866' },
    },
    {
      method: 'GALA',
      paradigm: 'llm-agent',
      result: 0.4222,
      cohort: 'rcaeval-re2-ob',
      metric: 'AC@1',
      system: 'OnlineBoutique',
      note: 'Agentic ReAct; 45.59% R@1',
      provenance: { kind: 'published', source: 'Tian et al.', arxivId: '2508.12472' },
    },
    {
      method: 'mABC',
      paradigm: 'llm-agent',
      result: 0.3998,
      cohort: 'rcaeval-re2-ob',
      metric: 'AC@1',
      system: 'OnlineBoutique',
      note: 'Multi-agent majority voting',
      provenance: { kind: 'published', source: 'mABC', arxivId: '2404.12135' },
    },
    {
      method: 'RCAgent',
      paradigm: 'llm-agent',
      result: 0.2532,
      cohort: 'rcaeval-re2-ob',
      metric: 'AC@1',
      system: 'OnlineBoutique',
      note: 'ReAct + tools',
      provenance: { kind: 'published', source: 'RCAgent', arxivId: '2310.16340' },
    },
    {
      method: 'OpenRCA',
      paradigm: 'llm-agent',
      result: 0.15,
      cohort: 'rcaeval-re2-ob',
      metric: 'AC@1',
      system: 'OnlineBoutique',
      note: 'Approximate figure; venue-only provenance (no arXiv id recorded)',
      provenance: { kind: 'published', source: "OpenRCA (ICLR'25), Xu et al." },
    },

    // ── rcaeval-three-system (270 cases, A@1) ─────────────
    {
      method: 'OpsHarness (avg of 4 backbones)',
      paradigm: 'llm-agent',
      result: 0.59,
      cohort: 'rcaeval-three-system',
      metric: 'A@1',
      note: 'Self-evolving external harness over a general agent; 63.4 % over the bare agent, 4.02x over specialized ones',
      provenance: { kind: 'published', source: 'Huang et al., OpsHarness', arxivId: '2608.25661' },
    },

    // ── rcaeval-single-system ─────────────────────────────
    {
      method: 'StableRCA',
      paradigm: 'graph-free-deterministic',
      result: 0.77,
      cohort: 'rcaeval-single-system',
      metric: 'Top-1',
      system: 'SockShop',
      note: 'Robust graph-agnostic mechanism-level RCA',
      provenance: { kind: 'published', source: 'Lin et al.', arxivId: '2606.05636' },
    },
    {
      method: 'MARLIN',
      paradigm: 'deterministic-causal',
      result: 0.611,
      cohort: 'rcaeval-single-system',
      metric: 'PR@1',
      system: 'OnlineBoutique',
      provenance: { kind: 'published', source: 'sota2.com (Mar 2026)' },
    },
    {
      method: 'DynaCausal',
      paradigm: 'multimodal',
      result: 0.63,
      cohort: 'rcaeval-single-system',
      metric: 'AC@1',
      note: 'Averaged over mixed public benchmarks, not RCAEval-only',
      provenance: { kind: 'published', source: 'Zhang et al. (CUHK-SZ)', arxivId: '2510.22613' },
    },

    // ── rcabench-agent-panel (500 cases, Acc@1) ───────────
    //
    // Table 2 of arXiv:2608.21310v2, read verbatim from the arXiv HTML on 2027-01-02: ten
    // framework-backbone configurations (nine frameworks, two backbones) on the same 500 RCABench
    // cases. Cost is the paper's per-case column (ktok = input + output tokens in thousands, USD
    // at the 2026-02-15 list prices); rounds are the paper's `avg` column and are omitted where the
    // paper reports no round split. The best arm is ThinkDepth.ai on Claude Sonnet 4.6 at 90.0 %.
    {
      method: 'ThinkDepth.ai (Claude Sonnet 4.6)',
      paradigm: 'llm-agent',
      result: 0.9,
      cohort: 'rcabench-agent-panel',
      metric: 'Acc@1',
      note: 'Node F1 0.79 / Edge F1 0.64 (avg); best of the ten published arms',
      cost: { usdPerCase: 4.64, ktokPerCase: 1465, roundsPerCase: 31.2 },
      provenance: {
        kind: 'published',
        source: 'Lu et al., Beyond Fault Localization (arXiv:2608.21310v2) Table 2',
        arxivId: '2608.21310',
      },
    },
    {
      method: 'ClaudeCode (Qwen3.5-Plus)',
      paradigm: 'llm-agent',
      result: 0.796,
      cohort: 'rcabench-agent-panel',
      metric: 'Acc@1',
      note: 'Node F1 0.76 / Edge F1 0.57 (avg); general coding harness',
      cost: { usdPerCase: 0.18, ktokPerCase: 1512, roundsPerCase: 53.6 },
      provenance: {
        kind: 'published',
        source: 'Lu et al., Beyond Fault Localization (arXiv:2608.21310v2) Table 2',
        arxivId: '2608.21310',
      },
    },
    {
      method: 'ThinkDepth.ai (Qwen3.5-Plus)',
      paradigm: 'llm-agent',
      result: 0.792,
      cohort: 'rcabench-agent-panel',
      metric: 'Acc@1',
      note: 'Node F1 0.78 / Edge F1 0.59 (avg); the same framework on the other backbone',
      cost: { usdPerCase: 0.21, ktokPerCase: 1744, roundsPerCase: 44.7 },
      provenance: {
        kind: 'published',
        source: 'Lu et al., Beyond Fault Localization (arXiv:2608.21310v2) Table 2',
        arxivId: '2608.21310',
      },
    },
    {
      method: 'AIQ (Qwen3.5-Plus)',
      paradigm: 'llm-agent',
      result: 0.776,
      cohort: 'rcabench-agent-panel',
      metric: 'Acc@1',
      note: 'Node F1 0.77 / Edge F1 0.55 (avg)',
      cost: { usdPerCase: 0.19, ktokPerCase: 1516, roundsPerCase: 51.1 },
      provenance: {
        kind: 'published',
        source: 'Lu et al., Beyond Fault Localization (arXiv:2608.21310v2) Table 2',
        arxivId: '2608.21310',
      },
    },
    {
      method: 'TaskWeaver (Qwen3.5-Plus)',
      paradigm: 'llm-agent',
      result: 0.652,
      cohort: 'rcabench-agent-panel',
      metric: 'Acc@1',
      note: 'Node F1 0.70 / Edge F1 0.47 (avg); fixed-plan framework',
      cost: { usdPerCase: 0.09, ktokPerCase: 672, roundsPerCase: 13.7 },
      provenance: {
        kind: 'published',
        source: 'Lu et al., Beyond Fault Localization (arXiv:2608.21310v2) Table 2',
        arxivId: '2608.21310',
      },
    },
    {
      method: 'RCLAgent V2 (Qwen3.5-Plus)',
      paradigm: 'llm-agent',
      result: 0.534,
      cohort: 'rcabench-agent-panel',
      metric: 'Acc@1',
      note: 'Node F1 0.59 / Edge F1 0.35 (avg); one sub-agent per span',
      cost: { usdPerCase: 0.13, ktokPerCase: 773, roundsPerCase: 140 },
      provenance: {
        kind: 'published',
        source: 'Lu et al., Beyond Fault Localization (arXiv:2608.21310v2) Table 2',
        arxivId: '2608.21310',
      },
    },
    {
      method: 'GoS (Qwen3.5-Plus)',
      paradigm: 'llm-agent',
      result: 0.482,
      cohort: 'rcabench-agent-panel',
      metric: 'Acc@1',
      note: 'Node F1 0.64 / Edge F1 0.40 (avg); hypotheses fixed up front; no round split reported',
      cost: { usdPerCase: 0.01, ktokPerCase: 92 },
      provenance: {
        kind: 'published',
        source: 'Lu et al., Beyond Fault Localization (arXiv:2608.21310v2) Table 2',
        arxivId: '2608.21310',
      },
    },
    {
      method: 'OpenRCA (Qwen3.5-Plus)',
      paradigm: 'llm-agent',
      result: 0.466,
      cohort: 'rcabench-agent-panel',
      metric: 'Acc@1',
      note: 'Node F1 0.52 / Edge F1 0.25 (avg); commits early',
      cost: { usdPerCase: 0.05, ktokPerCase: 364, roundsPerCase: 6.4 },
      provenance: {
        kind: 'published',
        source: 'Lu et al., Beyond Fault Localization (arXiv:2608.21310v2) Table 2',
        arxivId: '2608.21310',
      },
    },
    {
      method: 'OpsAgent (Qwen3.5-Plus)',
      paradigm: 'llm-agent',
      result: 0.458,
      cohort: 'rcabench-agent-panel',
      metric: 'Acc@1',
      note: 'Node F1 0.65 / Edge F1 0.42 (avg); pre-extracted feature set, no telemetry queries; no round split reported',
      cost: { usdPerCase: 0.01, ktokPerCase: 83 },
      provenance: {
        kind: 'published',
        source: 'Lu et al., Beyond Fault Localization (arXiv:2608.21310v2) Table 2',
        arxivId: '2608.21310',
      },
    },
    {
      method: 'mABC (Qwen3.5-Plus)',
      paradigm: 'llm-agent',
      result: 0.426,
      cohort: 'rcabench-agent-panel',
      metric: 'Acc@1',
      note: 'Node F1 0.41 / Edge F1 0.09 (avg); no round split reported',
      cost: { usdPerCase: 0.04, ktokPerCase: 163 },
      provenance: {
        kind: 'published',
        source: 'Lu et al., Beyond Fault Localization (arXiv:2608.21310v2) Table 2',
        arxivId: '2608.21310',
      },
    },

    // ── cross-benchmark ───────────────────────────────────
    {
      method: 'RCLAgent',
      paradigm: 'llm-agent',
      result: 0.6515,
      cohort: 'cross-benchmark',
      metric: 'Recall@1',
      system: 'AIOPS-2022',
      note: 'Distinct from AIOps2025 (AgenticOpsEval)',
      provenance: { kind: 'published', source: 'Zhang et al. (PKU/Huawei)', arxivId: '2605.14866' },
    },
    {
      method: 'RCLAgent',
      paradigm: 'llm-agent',
      result: 0.8235,
      cohort: 'cross-benchmark',
      metric: 'Recall@1',
      system: 'Augmented-TrainTicket',
      note: "The authors' own augmentation of TrainTicket",
      provenance: { kind: 'published', source: 'Zhang et al. (PKU/Huawei)', arxivId: '2605.14866' },
    },
    {
      method: 'TD-RCA',
      paradigm: 'multimodal',
      result: 0.939,
      cohort: 'cross-benchmark',
      metric: 'HR@1',
      system: 'TrainTicket',
      note: "VAE-GNN with dual-perspective decoupling; 0.943 on SocialNetwork. Names the failure mode this engine's containment pass was built for: a victim whose symptoms are LOUDER than its root",
      provenance: {
        kind: 'published',
        source: 'He et al., IWQoS 2026',
        doi: '10.1109/IWQoS70441.2026.11661074',
      },
    },
    {
      method: 'eIRWR',
      paradigm: 'deterministic-causal',
      result: 0.75,
      cohort: 'cross-benchmark',
      metric: 'MRR',
      system: 'Alibaba-trace-12k-25k',
      note: 'Reverse-edge and self-loop augmented random walk; MRR 0.94 at high root visibility. Its ablation is the load-bearing part: elastic damping on the transition matrix is mathematically equivalent to raising the restart probability, so published "damping" gains are restart gains',
      provenance: { kind: 'published', source: 'eIRWR', arxivId: '2608.08073' },
    },
    {
      method: "FSE'26 best-of-11",
      paradigm: 'multimodal',
      result: 0.37,
      cohort: 'cross-benchmark',
      metric: 'Top@1-best',
      system: 'FSE26-fault-propagation',
      note: 'Best of 11 re-evaluated SOTA models on the hard benchmark',
      provenance: { kind: 'published', source: "Fang et al. (FSE'26)", arxivId: '2510.04711' },
    },
    {
      method: "FSE'26 avg-of-11",
      paradigm: 'multimodal',
      result: 0.21,
      cohort: 'cross-benchmark',
      metric: 'Top@1-avg',
      system: 'FSE26-fault-propagation',
      note: 'Average of 11 re-evaluated SOTA models on the hard benchmark',
      provenance: { kind: 'published', source: "Fang et al. (FSE'26)", arxivId: '2510.04711' },
    },
    {
      method: 'ORCA frontier agents',
      paradigm: 'llm-agent',
      result: 0.253,
      cohort: 'cross-benchmark',
      metric: 'accuracy',
      system: 'Astronomy-Shop',
      note: 'Medium tasks; Hard = 10.0%; 7–40% hallucinated root causes',
      provenance: {
        kind: 'published',
        source: 'ORCA-bench (Cornell Tech/Traversal)',
        arxivId: '2607.28545',
      },
    },
  ];

  return Object.freeze({
    version: SOTA_LEADERBOARD_VERSION,
    generatedAt,
    entries: Object.freeze(entries),
  });
}
