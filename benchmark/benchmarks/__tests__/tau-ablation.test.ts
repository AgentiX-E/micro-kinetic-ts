/**
 * Tests for the tau-channel ablation report aggregation.
 *
 * The report must keep two claims separate: (1) the switch is MECHANICALLY live — on a tree with a
 * real latency scale, on/off reorder; (2) the BENCHMARK contribution on normalised-latency corpora
 * is a different, usually-zero number. Conflating them is how a mechanism gets credited with an
 * accuracy it never produced.
 */
import { describe, expect, it } from 'vitest';
import {
  aggregateTauAblation,
  formatTauAblationReport,
  type TauCaseRow,
} from '../src/tau-ablation-report.js';

function row(
  name: string,
  top1Changed: boolean,
  changedPositions: number,
  latencyScale: number,
): TauCaseRow {
  return { name, top1Changed, changedPositions, latencyScale };
}

describe('aggregateTauAblation', () => {
  it('reports an empty population honestly', () => {
    const a = aggregateTauAblation([]);
    expect(a.cases).toBe(0);
    expect(a.top1Changed).toBe(0);
    expect(a.mechanicallyLive).toBe(false);
  });

  it('counts Top-1 changes and marks the mechanism live when any case reorders', () => {
    const a = aggregateTauAblation([
      row('real-latency-a', true, 2, 900),
      row('real-latency-b', false, 0, 900),
      row('normalised', false, 0, 1),
    ]);
    expect(a.cases).toBe(3);
    expect(a.top1Changed).toBe(1);
    expect(a.changedPositionsTotal).toBe(2);
    expect(a.mechanicallyLive).toBe(true);
  });

  it('reports a reorder on a normalised-latency case when one occurs', () => {
    const a = aggregateTauAblation([
      row('norm-reorder', true, 1, 1),
      row('norm-stable', false, 0, 1),
    ]);
    expect(a.normalisedTop1Changed).toBe(1);
    expect(a.realScaleTop1Changed).toBe(0);
    expect(a.mechanicallyLive).toBe(true);
  });

  it('marks the mechanism dormant when no case reorders', () => {
    const a = aggregateTauAblation([
      row('normalised-a', false, 0, 1),
      row('normalised-b', false, 0, 1),
    ]);
    expect(a.top1Changed).toBe(0);
    expect(a.mechanicallyLive).toBe(false);
  });

  it('splits real-scale from normalised-scale latency cases', () => {
    const a = aggregateTauAblation([row('real', true, 3, 500), row('norm', false, 0, 1)]);
    expect(a.realScaleCases).toBe(1);
    expect(a.normalisedCases).toBe(1);
    expect(a.realScaleTop1Changed).toBe(1);
    expect(a.normalisedTop1Changed).toBe(0);
  });
});

describe('formatTauAblationReport', () => {
  it('names the mechanism and benchmark columns separately and states the caveat', () => {
    const text = formatTauAblationReport(
      aggregateTauAblation([row('link-900ms', true, 2, 900), row('link-1ms', false, 0, 1)]),
    );
    expect(text).toContain('MECHANISM');
    expect(text).toContain('BENCHMARK');
    expect(text).toContain('normalised');
    expect(text).toContain('1/2');
  });

  it('credits the benchmark when a normalised-latency case actually reorders', () => {
    const text = formatTauAblationReport(aggregateTauAblation([row('norm-reorder', true, 1, 1)]));
    expect(text).toContain('τ contributes on this corpus');
    expect(text).toContain('1/1');
  });

  it('renders n/a for the benchmark column when the population is all real-scale', () => {
    const text = formatTauAblationReport(aggregateTauAblation([row('real-only', true, 1, 500)]));
    expect(text).toContain('normalised-latency Top-1 change: n/a');
  });

  it('refuses to claim SOTA contribution from a dormant switch', () => {
    const text = formatTauAblationReport(aggregateTauAblation([row('norm', false, 0, 1)]));
    expect(text).toContain('NO accuracy contribution measured');
    expect(text).toContain('0/1');
  });
});
