/**
 * The corpus census: every path that builds an RCAEval corpus, and the ONE owner that assembles it.
 *
 * ## The defect
 *
 * The corpus an RCAEval case presents to the engine is not just its metrics — it is the metrics, a call graph
 * **augmented from the case's own observed spans**, the two direction-carrying inputs, and (on RE3) the
 * per-service span-activity counts. **Four files assembled it, and they did not agree:**
 *
 * | path | augmentation | `failedTraceEdges` | `edgeLatency` |
 * | --- | --- | --- | --- |
 * | `run-rcaeval.ts` (the published cells) | `{ minCallFrequency: 1 }` | streaming pass over `traces.csv` | the capped span list |
 * | `run-ablation.ts` (the ledger) | **none** | streaming pass | streaming pass |
 * | `run-optimize.ts` (the weight search) | `{ minCallFrequency: 1 }` | **the capped span list** | the capped span list |
 *
 * So the published cells ranked on the pruned graph, the study on the unpruned one, and the search on a graph
 * whose failed-edge input was a **truncation** of the shipped one. The golden's own artifact states the size of
 * the step two of the three were taking or not taking: `50/50 cases with traces, 50 pruned, avg edges: 20 → 9`
 * (RE2 OB), `218 → 39` (RE2 TT), `23 → 9` (RE3 OB), `218 → 41` (RE3 TT).
 *
 * **The measured cost was one cell in fourteen** — RE2 TrainTicket, +1.8pp in the unpruned direction — with the
 * other thirteen identical per fault type. Small, and beside the point: which graph a run ranks on was a
 * property of *which runner was invoked*. That is the same failure this repository has now repaired for
 * three quantities, and it is the register's own law — *a quantity with N implementations is a quantity with
 * no convention.*
 *
 * ## What this fence holds
 *
 * Source-shape, because the runners call `main()` at import time and are importable by nothing. The two
 * assertions that matter are an ABSENCE (no RCAEval assembler reaches the loader's conversion or the
 * augmenter directly) and an EXACT SET (the paths that legitimately do not use the owner, so it cannot grow
 * silently).
 *
 * A previous revision added a third thing for the owner to own: **which view of `edgeLatency` each run ranks on.** The
 * three views differ in their input and in the unit of a start time, so a runner that selected one itself would
 * be the fifth composition — the defect this file exists to have closed. The fence therefore asserts the
 * selection happens through the owner (`views[options.latencyFrom]`), that the published view is the composed
 * one, and that each call site STATES its view rather than defaulting into one.
 *
 * @module benchmarks/__tests__/corpus-assembly
 */

import { readFileSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { DEFAULT_LATENCY_SOURCE } from '../src/rcaeval-corpus.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(HERE, '..', 'src');

const read = (name: string): string => readFileSync(resolve(SRC, name), 'utf8');
const sources = readdirSync(SRC).filter((n) => n.endsWith('.ts'));

/** The three paths that build their corpus from `RCAEvalLoader` cases plus a `traces.csv`. */
const RCAEVAL_ASSEMBLERS = ['run-rcaeval.ts', 'run-ablation.ts', 'run-optimize.ts'] as const;

/**
 * The paths that build a corpus and do NOT go through this owner, and why each is legitimate. An exact set
 * rather than an exclusion: a set that grows without a note is a set nobody can audit, and this is the list a
 * reviewer must empty or extend deliberately.
 */
const NOT_THE_RCAEVAL_CORPUS: readonly string[] = [
  // A different loader and a different case format (`case.json`), with no span data at all — the FSE'26 half
  // has never had a trace-topology step to share, which is itself the reason its corpus must be re-checked
  // before any augmentation is enrolled there.
  'run-fse26.ts',
  // Synthetic cases built by `generateCase`: there are no traces, so there is nothing to assemble.
  'run-local-bench.ts',
  // A previous revision: the fault-free profile builder. It READS cases — that is the whole job, one window per case
  // — and it never builds a corpus to rank: nothing it produces is scored, and its output is a band per
  // (service, channel) rather than a case. It is listed here because the census reads "loads a case without the
  // owner" and that reading is correct about the code and wrong about the question.
  //
  // The LIBRARY half is the one named, and only it: the entry (`build-fault-free-profile.ts`) is the three-line
  // `main()` shim every runner here has, so it loads nothing and the regex does not match it. Naming both would
  // have made this exact set a superset of what the census can find, which is the same drift in the other
  // direction.
  'fault-free-profile-build.ts',
  // A previous revision: the free-investigation arm's runner. It loads FSE'26 cases for the same reason the profile
  // builder does — a tool surface built from the case's own telemetry — and it assembles no corpus: every case it
  // reads is scored on its own, against the engine's verdict on that case, so there is no corpus to share an owner
  // with. `query-agent.ts`, its library half, loads nothing and does not appear here.
  'run-query-agent.ts',
  // A previous revision: the failure-code census. It loads FSE'26 cases to read each one's DIRECT callers and callees of
  // the truth — one hop, because two would blur the reversal/overshoot distinction the codes exist to draw — and it
  // assembles no corpus: the population it counts is the ARTIFACT's rows, scored one case at a time.
  'run-agentic-failure-codes.ts',
  // A previous revision: the identity-gated base-anomaly screen. It loads FSE'26 cases through the FSE'26 loader to
  // replay the engine's own per-case ranking under two shapes, and it assembles no RCAEval corpus: each case
  // is scored on its own and compared with the published per-case verdicts.
  'run-base-anomaly-screen.ts',
  // A previous revision: the interface witness, read off each case's failing interfaces. It loads FSE'26 cases because
  // novelty is a column of the CASE, and it assembles no corpus: what it counts is how often one predicate over
  // those columns names the service the artifact already answered with. The witness file it writes is the case's
  // own evidence, not a ranking input — nothing downstream of it ranks anything.
  'run-edge-novel-census.ts',
  // A previous revision: the trace-channel census. It loads FSE'26 cases because the ablation IS an edit to the
  // case -- empty one bridge field and re-score -- so the case must be the thing it holds, and it assembles no
  // corpus: the five arms are five readings of ONE case, and nothing it writes is a ranking input. It is an
  // outsider for the same reason `run-fse26.ts` is: a different loader, a different case format, no spans.
  'run-trace-census.ts',
  // A previous revision: the channel split, read off each case's own metric families. It loads FSE'26 cases because the
  // KIND of channel a departure lives in is a column of the CASE, and it assembles no corpus: what it prices is how
  // often one predicate over those columns would rename an answer the artifact already settled. The profile file
  // it writes is the case's own evidence, not a ranking input.
  'run-channel-split.ts',
  // A previous revision: the miss-level forensic audit. It loads FSE'26 cases one at a time to classify each
  // recorded miss against the FSE-072 propagation taxonomy and to cross-check the recorded verdict's
  // nine fields; it assembles no RCAEval corpus, ranks nothing, and writes only the audit artifact
  // for the 22 pre-registered misses.
  'run-miss-forensic-audit.ts',
];

/**
 * A file's text with every innermost parenthesised group emptied, applied until it stops changing.
 *
 * The assertion below is about ARGUMENT COUNT. A regex over raw text cannot count arguments, because a nested
 * call puts a comma inside an argument list without adding an argument:
 * `loader.toBenchmarkCase(rawForArm(base, arm))` is a ONE-argument call that reads as `(a, b)`. That false
 * positive was found by the trace-channel census, whose call is exactly that shape — so the nesting is
 * flattened first and the fence keeps measuring what it says it measures instead of being relaxed.
 *
 * @param text - The file's source.
 * @returns The source with nested groups collapsed to `()`.
 */
function flattenNesting(text: string): string {
  let current = text;
  let previous: string;
  do {
    previous = current;
    current = current.replace(/\([^()]*\)/g, '()');
  } while (current !== previous);
  return current;
}

describe('the corpus has one owner, and four paths used to assemble it', () => {
  it('routes every RCAEval assembler through the owner, and reaches the loader or augmenter nowhere else', () => {
    // The ABSENCE half. A new `loader.toBenchmarkCase(...)` or `augmentTopologyWithTraces(...)` in a runner
    // is the fifth implementation, and this is the assertion that fails when one appears.
    for (const name of sources) {
      if (name === 'rcaeval-corpus.ts') continue;
      const text = read(name);
      // The RCAEval conversion is the THREE-argument one (`case, graph, suiteName`). The FSE'26 loader's
      // `toBenchmarkCase(raw)` is a different loader over a different corpus, so the assertion is scoped to
      // the signature that carries an assembled graph.
      expect(flattenNesting(text), `${name} must not convert a raw case itself`).not.toMatch(
        /\.toBenchmarkCase\([^)]*,\s*[a-zA-Z]/,
      );
      expect(text, `${name} must not augment a graph itself`).not.toContain(
        'augmentTopologyWithTraces(',
      );
    }
  });

  it('names the runners that build a corpus outside it, so the set cannot grow silently', () => {
    const outsiders = sources.filter((name) => {
      if (name === 'rcaeval-corpus.ts') return false;
      const text = read(name);
      // A corpus builder is a file that LOADS a case (or synthesises one) and does NOT go through the owner.
      // A helper that merely builds a graph is not one, which is why `rcaeval-topology.ts` is absent from this
      // list rather than excused in it — and the three assemblers are absent because they DO call the owner,
      // not because they were enumerated here.
      return /\.loadCase\(|generateCase\(/.test(text) && !text.includes('assembleRCAEvalCase(');
    });
    expect(outsiders.sort()).toEqual([...NOT_THE_RCAEVAL_CORPUS].sort());
  });

  it('has all three assemblers augment, because the published cells are the augmented corpus', () => {
    // The parity itself. `false` here is a run that ranks on a graph the published nine do not — which is
    // exactly what the study did before this, and it is why its RE2 TrainTicket cell read 69.9 against 68.1.
    for (const name of RCAEVAL_ASSEMBLERS) {
      const text = read(name);
      expect(text, `${name} calls the owner`).toContain('assembleRCAEvalCase(');
      expect(text, `${name} augments`).toContain('augmentFromTraces: true');
    }
  });

  it('states the shipped augmentation once, as a value rather than as two omitted arguments', () => {
    const owner = read('rcaeval-corpus.ts');
    expect(owner).toContain('export const SHIPPED_TRACE_AUGMENTATION');
    expect(owner).toMatch(/SHIPPED_TRACE_AUGMENTATION = \{ minCallFrequency: 1 \}/);
    // Used at the one call site, so the threshold is a constant and not a literal twice.
    expect(owner).toMatch(/augmentTopologyWithTraces\(graph, spans, SHIPPED_TRACE_AUGMENTATION\)/);
  });

  it('keeps the corpus OUT of the feature flags, which is the mistake that hid it for three iterations', () => {
    // A corpus property expressed as a ranking flag is a property with two owners and no statement about
    // which corpus a run used. The flag that did this was named `traceAugmentation` — the SHIPPED step's own
    // name — while its arm was `{ minCallFrequency: 0, discoverNewEdges: false, pruneUnobserved: true }`, a
    // third augmentation; it measured `+0.0` on RE2 and RE3, the only suites that have traces.
    const owner = read('rcaeval-corpus.ts');
    // The gate is the CALLER's declared option, asserted positively — a token absence would also be satisfied
    // by prose that merely discusses flags, and would be silent about the option ceasing to be the gate.
    expect(owner, 'the augmentation is gated on the caller option').toMatch(
      /if \(options\.augmentFromTraces\)/,
    );
    expect(owner, 'the owner takes no feature-flag type').not.toContain('FeatureFlags');
    expect(owner).not.toContain('extraTraceValidation');
    // Scoped to IDENTIFIER positions. Prose is allowed to name the retired flag — that is how a reader learns
    // what it was called — but no file may still USE it, as a member, a key or an access.
    for (const name of sources) {
      expect(read(name), `${name} still advertises the shipped step as a flag`).not.toMatch(
        /[.']traceAugmentation|traceAugmentation\s*[:?,)]/,
      );
    }
  });

  it('derives the two direction fields from different inputs, and says so', () => {
    // Not a tidiness defect to be fixed: `latWeight` multiplies the capped-span `edgeLatency`, so unifying the
    // two derivations would move a published number. The owner reproduces the composition and records why.
    //
    // Asserted as the VALUES, not as the sentence that explains them: the previous version of this fence pinned
    // the phrase "deliberately NOT re-derived", which is a claim about a comment — it passes if a reader
    // re-words it and passes if the code under it changes, so it guarded nothing. What has to hold is that the
    // streaming pass supplies `failedTraceEdges` and that the latency input stays the composed view.
    const owner = read('rcaeval-corpus.ts');
    expect(owner).toContain('countDirectionalInputs(');
    expect(owner).toMatch(/failedTraceEdges: streaming\.failedTraceEdges/);
    expect(owner, 'the latency input is a VIEW, selected by the corpus owner').toMatch(
      /edgeLatency: views\[options\.latencyFrom\]/,
    );
    // The default is asserted as a VALUE, not as the text that declares it. The line above this fence pinned
    // `/DEFAULT_LATENCY_SOURCE: LatencySource = 'shipped'/` — a regex over the source, which passes when the
    // declaration is re-worded and, more to the point, cannot fail for the reason that matters: a default that
    // CHANGES while the test still describes the old one. A previous revision changed it, and this version would have
    // gone red on the value while the text fence went red only because the literal moved.
    expect(DEFAULT_LATENCY_SOURCE, 'the default view is the one a bare run ranks on').toBe(
      'whole-file',
    );
    // The `shipped` composition still exists as code and still carries the unit defect — the view was replaced,
    // not deleted, so a dispatch can still reproduce the published cells and this repository can still say what
    // they were taken with.
    expect(owner).toMatch(/startTime: s\.startTime \* 1000/);
  });
});
