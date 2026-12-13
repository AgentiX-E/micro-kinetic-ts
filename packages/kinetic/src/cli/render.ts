/**
 * CLI rendering: pipeline results → the text a command prints.
 *
 * Every renderer is pure — it takes a result and returns a string — so the exact output a
 * user sees is asserted in tests by comparing strings, with no capture of `console`.
 *
 * The JSON rendered for `analyze` states what the denoising stage was actually given
 * (`alertsConsidered`) and whether it ran at all (`skipped`). Without those two fields a
 * reader cannot tell "nothing was denoised" from "denoising found nothing coincidental",
 * and the previous output invited exactly that confusion.
 *
 * @module cli/render
 */

import type { DenoiseResult } from '@agentix-e/micro-kinetic-core';

import type { RunResult } from '../benchmarks/runners/benchmark-runner.js';
import type { RCAPipelineResult } from '../pipeline/rca-pipeline.js';

import { formatJson } from './formatters/json.js';
import { formatDenoiseTable, formatRCATable } from './formatters/table.js';

/** The two output formats a command may select. */
export type OutputFormat = 'table' | 'json';

/** Render the pipeline result. */
export function renderAnalyze(result: RCAPipelineResult, format: OutputFormat): string {
  const denoiseStage = result.stages.find((stage) => stage.stage === 'Stosszahlansatz Denoising');
  if (format === 'json') {
    return formatJson({
      rootCauses: result.rootCauses,
      chronicDetected: result.chronicDetected,
      denoise: {
        // Absent when the scenario disables denoising; `0` when it was enabled with no alerts.
        alertsConsidered: result.denoiseInputAlerts?.length,
        skipped: denoiseStage?.skipped ?? false,
      },
      stages: result.stages.map((stage) => ({
        stage: stage.stage,
        success: stage.success,
        skipped: stage.skipped ?? false,
        durationMs: stage.durationMs,
        error: stage.error,
      })),
      totalDurationMs: result.totalDurationMs,
    });
  }
  return renderAnalyzeTable(result);
}

/** Render the pipeline result as a human-readable report. */
function renderAnalyzeTable(result: RCAPipelineResult): string {
  const lines: string[] = [formatRCATable(result.rootCauses), ''];
  lines.push(`Total duration: ${result.totalDurationMs}ms`);
  lines.push(`Chronic fault detected: ${result.chronicDetected ? 'Yes' : 'No'}`);
  lines.push(`Alerts considered: ${result.denoiseInputAlerts?.length ?? 0}`);
  lines.push('');
  lines.push('Pipeline Stages:');
  for (const stage of result.stages) {
    const status = stage.skipped === true ? 'SKIP' : stage.success ? 'OK' : 'FAIL';
    lines.push(`  [${status}] ${stage.stage} (${stage.durationMs}ms)`);
    if (stage.error !== undefined) {
      lines.push(`         Error: ${stage.error}`);
    }
  }
  return lines.join('\n');
}

/** Render the denoising result. */
export function renderDenoise(result: DenoiseResult, format: OutputFormat): string {
  return format === 'json' ? formatJson(result) : formatDenoiseTable(result);
}

/** One per-fault-type line of the benchmark table. */
function faultTypeLines(run: RunResult): string[] {
  const header = `  ${'Fault type'.padEnd(22)} ${'Cases'.padStart(6)} ${'Top-1'.padStart(8)}`;
  const lines = [header, `  ${'-'.repeat(22)} ${'-'.repeat(6)} ${'-'.repeat(8)}`];
  for (const [faultType, metric] of run.perFaultType) {
    lines.push(
      `  ${faultType.padEnd(22)} ${String(metric.cases).padStart(6)} ${`${(metric.accuracy * 100).toFixed(1)}%`.padStart(8)}`,
    );
  }
  return lines;
}

/**
 * Render a measured benchmark run.
 *
 * @param run - Result of the benchmark runner.
 * @param format - Output format.
 * @returns The text to print.
 */
export function renderBenchmark(run: RunResult, format: OutputFormat): string {
  if (format === 'json') {
    return formatJson({
      suiteName: run.suiteName,
      totalCases: run.totalCases,
      avgTop1: run.avgTop1,
      avgTop3: run.avgTop3,
      avgTop5: run.avgTop5,
      locationAccuracy: run.locationAccuracy,
      typeAccuracy: run.typeAccuracy,
      perFaultType: Object.fromEntries(run.perFaultType),
      durationMs: run.duration,
      failedCases: run.failures.length,
    });
  }

  const percent = (value: number): string => `${(value * 100).toFixed(2)}%`;
  return [
    `Suite:      ${run.suiteName}`,
    `Cases:      ${run.totalCases}`,
    `Top-1:      ${percent(run.avgTop1)}`,
    `Top-3:      ${percent(run.avgTop3)}`,
    `Top-5:      ${percent(run.avgTop5)}`,
    `Location:   ${percent(run.locationAccuracy)}`,
    `Fault type: ${percent(run.typeAccuracy)}`,
    `Duration:   ${run.duration}ms`,
    '',
    'Per fault type:',
    ...faultTypeLines(run),
  ].join('\n');
}
