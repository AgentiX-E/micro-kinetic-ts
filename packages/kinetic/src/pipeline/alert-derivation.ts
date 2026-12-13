/**
 * Alert derivation from observed anomalies.
 *
 * The denoising stage needs `AlertRecord`s. In production they come from the monitoring
 * system, but the pipeline has no alert feed and used to pass an empty list — which made
 * the stage report success while denoising nothing. That is worse than a failure: a
 * consumer cannot tell "no coincidental alerts" from "no alerts were ever considered".
 *
 * This module supplies the missing input honestly: it derives one alert per time series
 * whose samples cross that series' own median-absolute-deviation band, which is the same
 * robust criterion the rest of the engine uses for onset detection. Every field of the
 * emitted alert is measured from the series (timestamps, values, the band edge), and the
 * alert id names its origin, so a derived alert can never be mistaken for an observed one.
 *
 * Mapping to Deng Yu's Stosszahlansatz argument: the hypothesis is about the *joint*
 * distribution of many alerts factorising into a product of marginals. The derivation
 * decides which alerts exist; it does not assume they are independent, which is what the
 * denoiser then tests against the coupling matrix.
 *
 * @module pipeline/alert-derivation
 */

import type { AlertRecord, MetricMap, TimeSeries } from '@agentix-e/micro-kinetic-core';

import { computeMADThreshold } from '../signals/mad-threshold.js';

/** Prefix carried by every derived alert id, so provenance survives serialisation. */
export const DERIVED_ALERT_ID_PREFIX = 'derived';

/**
 * A deviation ratio at or above this value is reported as `critical`, below it as
 * `warning`. The boundary is stated rather than tuned: `critical` means the sample sits at
 * least three MAD bands from the median, `warning` means it crossed the band at all.
 */
const CRITICAL_DEVIATION_RATIO = 3;

/** Severity for a crossing, from how far past the band the sample sits. */
function severityFor(deviationRatio: number): AlertRecord['severity'] {
  return deviationRatio >= CRITICAL_DEVIATION_RATIO ? 'critical' : 'warning';
}

/**
 * Derive at most one alert per series: its earliest sample that leaves the MAD band.
 *
 * One alert per series (rather than one per outlying sample) keeps the alert set a
 * statement about *which services* are abnormal, which is the quantity the coupling matrix
 * is built from; a series that is abnormal for a thousand consecutive samples would
 * otherwise dominate that matrix with repetition of a single event.
 *
 * @param series - One metric series for one service.
 * @param serviceId - Service the series belongs to.
 * @returns The first crossing as an alert, or `undefined` when the series stays inside its band.
 */
function deriveFromSeries(series: TimeSeries, serviceId: string): AlertRecord | undefined {
  const { median, threshold } = computeMADThreshold(series.values);
  // A zero-width band (constant series, or too few samples to estimate a spread) carries no
  // information about what is abnormal; every sample would either cross it or none could.
  if (threshold === 0) return undefined;

  for (let index = 0; index < series.values.length; index++) {
    const value = series.values[index]!;
    const deviation = Math.abs(value - median);
    if (deviation <= threshold) continue;

    const timestamp = series.timestamps[index]!;
    const bound = median + Math.sign(value - median) * threshold;
    return {
      id: `${DERIVED_ALERT_ID_PREFIX}:${serviceId}:${series.label}`,
      serviceId,
      severity: severityFor(deviation / threshold),
      timestamp,
      metric: series.label,
      value,
      threshold: bound,
      message: `${series.label} left its MAD band: ${value} vs ${bound.toFixed(3)}`,
    };
  }

  return undefined;
}

/**
 * Derive the alert set for a metric map.
 *
 * The result is deterministic: services and series are visited in the map's own iteration
 * order, so two runs over the same input produce the same alert order.
 *
 * @param metrics - Time series per service, as supplied to the pipeline.
 * @returns One alert per series that crossed its band, in input order.
 */
export function deriveAlertsFromAnomalies(metrics: MetricMap): AlertRecord[] {
  const alerts: AlertRecord[] = [];
  for (const [serviceId, series] of metrics) {
    for (const one of series) {
      const alert = deriveFromSeries(one, serviceId);
      if (alert !== undefined) alerts.push(alert);
    }
  }
  return alerts;
}
