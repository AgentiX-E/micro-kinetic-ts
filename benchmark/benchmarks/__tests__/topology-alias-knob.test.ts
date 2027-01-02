/**
 * The alias A/B is stated by a dispatch, not by the repository.
 *
 * ## The defect this fence exists for
 *
 * A previous revision shipped the rule behind `BENCHMARK_TOPOLOGY_ALIASES`, read by all eleven jobs from one
 * **repository variable**. That is the right mechanism for a *supplier's billing state*
 * (`BENCHMARK_EMBEDDING_FALLBACK`), because an exhausted balance is a property of the ACCOUNT and applies to every
 * run until it is fixed. It is the wrong mechanism for an A/B, and the 452 closeout recorded the consequence
 * rather than the cause: the run was held back because setting the variable would have turned the rule on for
 * whatever queued run drained next — so the treated arm would have had **no control**, and the control is the
 * whole reason an A/B can attribute a movement.
 *
 * The workflow's own header already states the general rule for the degraded-mode switch: an option that no
 * dispatch can state is a configuration nobody can name. A variable has the mirror-image defect — a state that a
 * dispatch cannot SCOPE. Both are answered the same way: make the arm a knob, which is per-run by construction.
 *
 * ## What this asserts
 *
 * 1. Every step that parses `anomaly_knobs` accepts `graphaliases`, and the count is read from the text rather
 *    than hard-coded, so a new job added without the arm fails here instead of shipping an unstateable arm.
 * 2. Both poles are accepted, because an ablation must be able to name the control it is read against, and an
 *    unrecognised value FAILS the step rather than defaulting (a typo that silently ran the control would publish
 *    an artifact whose configuration line disagrees with the dispatch).
 * 3. The arm writes `$GITHUB_ENV`, not `RANKING_ARG`: the graph is built before a single score is computed, and a
 *    ranking argument cannot reach it.
 * 4. The global read is GONE. A leftover `vars.BENCHMARK_TOPOLOGY_ALIASES` would re-introduce exactly the hazard
 *    this file exists to remove, and it would do it silently — a stale variable would win over nothing, because
 *    the knob writes the same name into the environment.
 * 5. The knob is named in the `anomaly_knobs` description, since that string is the only place a dispatcher can
 *    learn the vocabulary exists.
 *
 * @module __tests__/topology-alias-knob
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const WORKFLOW = resolve(
  fileURLToPath(new URL('.', import.meta.url)),
  '../../.github/workflows/benchmark-rcaeval.yml',
);

const text = readFileSync(WORKFLOW, 'utf8');

/** How many `for kv in` loops the file holds — one per job that parses the packed knob block. */
const KNOB_LOOPS = text.split('for kv in $(echo').length - 1;

describe('the alias knob — one arm, stated per run', () => {
  it('parses the packed block in at least one job, so the population below is not empty', () => {
    // The vacuity floor: a file that stopped parsing `anomaly_knobs` would make every count below zero and every
    // assertion below pass.
    expect(KNOB_LOOPS).toBeGreaterThan(0);
  });

  it('accepts `graphaliases` in every step that parses the block', () => {
    const arms = text.split('graphaliases=*)').length - 1;
    expect(arms).toBe(KNOB_LOOPS);
  });

  it('accepts both poles and fails on anything else', () => {
    expect(text).toContain('1) export BENCHMARK_TOPOLOGY_ALIASES=1 ;;');
    expect(text).toContain('0) export BENCHMARK_TOPOLOGY_ALIASES=0 ;;');
    const failures = text.split('anomaly_knobs: graphaliases takes 1 or 0').length - 1;
    expect(failures).toBe(KNOB_LOOPS);
  });

  it('exports the policy into the step that BUILDS the graph, because `$GITHUB_ENV` is one step too late', () => {
    // The first version of this arm wrote `$GITHUB_ENV`, and that is a no-op for the run it is in: `$GITHUB_ENV`
    // sets variables for SUBSEQUENT steps, and the knob block is parsed by the very step that then invokes the
    // runner. So the arm was accepted, the run started, and the rule was read as unset — an A/B that measured its
    // own control and would have reported the rule as worth nothing. `export` reaches the process this step
    // spawns, which is the only scope that matters.
    expect(text).not.toContain('BENCHMARK_TOPOLOGY_ALIASES=1" >> "$GITHUB_ENV"');
    const steps = text.split('\n      - name:');
    const armed = steps.filter((step) => step.includes('graphaliases=*)'));
    expect(armed.length).toBe(KNOB_LOOPS);
    for (const step of armed) {
      // The arm has to be in the same script as the invocation, or the export is again a statement about a
      // different process. Asserted as a pair rather than as one string: the invocation is what consumes it.
      expect(step).toContain('export BENCHMARK_TOPOLOGY_ALIASES=');
      expect(step).toContain('benchmarks/src/run-rcaeval.ts');
    }
    // And the arm must not grow a flag the parser does not accept: the switch is read from the environment
    // inside the graph builder, not from argv.
    expect(text).not.toContain('--graph-aliases');
  });

  it('no longer reads the repository variable, which is what made the A/B unscopable', () => {
    expect(text).not.toContain('vars.BENCHMARK_TOPOLOGY_ALIASES');
  });

  it('names the knob in the description a dispatcher reads', () => {
    // The `anomaly_knobs` description is a single YAML scalar; the key has to appear in it or the vocabulary is
    // undiscoverable from the dispatch form, which is the state `diagnose_decimals` was in before five tests.
    const start = text.indexOf('      anomaly_knobs:');
    const description = text.slice(start, text.indexOf('        required:', start));
    expect(description).toContain('graphaliases');
    expect(description).toContain('takes 1 or 0');
  });
});
