/**
 * StossDenoiser — coupling-sparsity-based alert denoising.
 *
 * Classifies alerts as true, coincidental or grouped using the coupling matrix and pairwise
 * statistical independence tests:
 *
 * 1. Group alerts into 60-second windows
 * 2. For each service pair in a window, run {@link IndependenceChecker.testIndependence}
 * 3. Classify a window: all pairs independent → coincidental; one dependent cluster spanning
 *    every service → true; otherwise singletons → coincidental and multi-service clusters → grouped
 * 4. Report `falsePositiveReduction` as the share of input alerts classified as coincidental
 *
 * The Stosszahlansatz naming marks the design motivation (loosely coupled services behave as
 * independent alerts). The code does not derive or verify a `K/N` error bound.
 *
 * @module noise/stoss/denoiser
 */

import type {
  AlertGroup,
  AlertRecord,
  CouplingSparsityMatrix,
  DenoiseResult,
  IDenoiseEngine,
  IndependenceResult,
  ServiceCallGraph,
  ServiceId,
} from '../../core/index.js';
import { DEFAULT_STOSS_PARAMS, invariant, invariantNonEmpty } from '../../core/index.js';
import { CouplingSparsityAnalyzer } from './coupling-analyzer.js';
import { IndependenceChecker } from './independence-checker.js';

/**
 * StossDenoiser — alert denoising via coupling sparsity.
 *
 * Implements IDenoiseEngine: computes the coupling matrix, checks groups and classifies alerts.
 */
export class StossDenoiser implements IDenoiseEngine {
  private readonly couplingAnalyzer: CouplingSparsityAnalyzer;
  private readonly independenceChecker: IndependenceChecker;

  /**
   * @param couplingAnalyzer - Coupling sparsity analyzer
   * @param independenceChecker - Independence checker (optional, creates default)
   */
  constructor(
    couplingAnalyzer?: CouplingSparsityAnalyzer,
    independenceChecker?: IndependenceChecker,
  ) {
    this.couplingAnalyzer = couplingAnalyzer ?? new CouplingSparsityAnalyzer();
    this.independenceChecker = independenceChecker ?? new IndependenceChecker();
  }

  /**
   * Compute the coupling sparsity matrix from alert history.
   *
   * Delegates to CouplingSparsityAnalyzer.
   *
   * @param alertHistory - Historical alert records
   * @param serviceGraph - Service call graph
   * @returns CouplingSparsityMatrix
   */
  public computeCouplingSparsity(
    alertHistory: readonly AlertRecord[],
    serviceGraph: ServiceCallGraph,
  ): CouplingSparsityMatrix {
    return this.couplingAnalyzer.computeCouplingSparsity(alertHistory, serviceGraph);
  }

  /**
   * Check whether an alert group satisfies the Stosszahlansatz independence condition.
   *
   * The group is independent when EVERY pair of distinct services it names is
   * independent under {@link IndependenceChecker.testIndependence}. The returned
   * decomposition error is the largest pairwise error and the confidence level is
   * the smallest pairwise confidence, so the group verdict is no stronger than its
   * weakest pair. A group that names a single service has no pair to test and is
   * reported as independent with zero decomposition error.
   *
   * @param alertGroup - Group of alerts to evaluate
   * @param coupling - Coupling sparsity matrix containing every service in the group
   * @returns Independence verdict for the group
   */
  public checkIndependence(
    alertGroup: AlertGroup,
    coupling: CouplingSparsityMatrix,
  ): IndependenceResult {
    invariantNonEmpty(alertGroup.alerts, 'alertGroup.alerts');
    invariant(coupling.matrix.length > 0, 'Coupling matrix must not be empty');

    const dimension = coupling.dimension;
    invariant(
      coupling.serviceIds.length === dimension,
      'coupling.serviceIds length must equal coupling.dimension',
    );

    const serviceIndexMap = new Map<ServiceId, number>();
    coupling.serviceIds.forEach((id, i) => serviceIndexMap.set(id, i));

    // Group the alerts by service; every service must be indexed by the coupling matrix.
    const alertsByService = new Map<ServiceId, AlertRecord[]>();
    for (const alert of alertGroup.alerts) {
      invariant(
        serviceIndexMap.has(alert.serviceId),
        `service '${alert.serviceId}' is not present in the coupling matrix serviceIds`,
      );
      const existing = alertsByService.get(alert.serviceId);
      if (existing === undefined) {
        alertsByService.set(alert.serviceId, [alert]);
      } else {
        existing.push(alert);
      }
    }

    const services = [...alertsByService.keys()];
    if (services.length < 2) {
      return {
        isIndependent: true,
        decompositionError: 0,
        sparsityThreshold: DEFAULT_STOSS_PARAMS.sparsityThreshold,
        confidenceLevel: 1,
      };
    }

    let isIndependent = true;
    let decompositionError = 0;
    let confidenceLevel = 1;
    for (let i = 0; i < services.length; i++) {
      const serviceA = services[i]!;
      for (let j = i + 1; j < services.length; j++) {
        const serviceB = services[j]!;
        const pair = this.independenceChecker.testIndependence(
          alertsByService.get(serviceA)!,
          alertsByService.get(serviceB)!,
          coupling.matrix,
          serviceIndexMap.get(serviceA)!,
          serviceIndexMap.get(serviceB)!,
        );
        if (!pair.isIndependent) isIndependent = false;
        if (pair.decompositionError > decompositionError) {
          decompositionError = pair.decompositionError;
        }
        if (pair.confidenceLevel < confidenceLevel) {
          confidenceLevel = pair.confidenceLevel;
        }
      }
    }

    return {
      isIndependent,
      decompositionError,
      sparsityThreshold: DEFAULT_STOSS_PARAMS.sparsityThreshold,
      confidenceLevel,
    };
  }

  /**
   * Denoise a batch of alerts using Stosszahlansatz analysis.
   *
   * **Algorithm:**
   * 1. Group alerts by service and time window
   * 2. For each pair of services, test Stosszahlansatz independence
   * 3. Classify:
   *    - Independent pair → each alert is a "coincidental alarm"
   *    - Non-independent, common root cause → "true alarm"
   *    - Non-independent, related pattern → "grouped alarm"
   * 4. Compute false positive reduction rate
   *
   * `falsePositiveReduction` is `coincidentalAlarms.length / alerts.length`.
   *
   * @param alerts - The alert batch to denoise
   * @param coupling - Pre-computed coupling sparsity matrix
   * @returns DenoiseResult with classified alerts
   */
  public denoise(alerts: readonly AlertRecord[], coupling: CouplingSparsityMatrix): DenoiseResult {
    invariantNonEmpty(alerts, 'alerts');
    invariant(coupling.matrix.length > 0, 'Coupling matrix must not be empty');

    const N = coupling.dimension;
    invariant(
      coupling.serviceIds.length === N,
      'coupling.serviceIds length must equal coupling.dimension',
    );

    // The coupling matrix's own `serviceIds` array is the single source of
    // truth for row/column semantics: index i of the flattened N×N matrix
    // corresponds to service `serviceIds[i]`. Mapping through this array (not
    // sorting or hashing) keeps the denoiser consistent with the analyzer that
    // produced the matrix.
    const serviceIndexMap = new Map<string, number>();
    coupling.serviceIds.forEach((id, i) => serviceIndexMap.set(id, i));

    // Every alert service must be present in the matrix's serviceIds. A
    // missing ID means the coupling matrix was built from a different service
    // graph; fail loudly rather than silently wrapping an index (the previous
    // implementation used `i % N`, which silently misindexed rows/columns).
    for (const alert of alerts) {
      invariant(
        serviceIndexMap.has(alert.serviceId),
        `service '${alert.serviceId}' is not present in the coupling matrix serviceIds`,
      );
    }

    // Step 1: Group alerts by time proximity and service
    const timeWindows = this.groupByTimeWindows(alerts);

    // Step 2: Analyze each time window
    const trueAlarmsList: AlertRecord[] = [];
    const coincidentalAlarmsList: AlertRecord[] = [];
    const groupedAlarmsList: AlertGroup[] = [];
    let groupId = 0;

    for (const windowAlerts of timeWindows) {
      if (windowAlerts.length <= 1) {
        // Single alert in window: keep as true alarm
        trueAlarmsList.push(windowAlerts[0]!);
        continue;
      }

      // Get unique services in this window
      const serviceSet = new Set(windowAlerts.map((a) => a.serviceId));
      const services = Array.from(serviceSet);

      if (services.length === 1) {
        // Same service, multiple alerts: keep all as true
        trueAlarmsList.push(...windowAlerts);
        continue;
      }

      // Test independence between pairs of services
      const independentPairs: Array<[number, number]> = [];
      const dependentPairs: Array<[number, number]> = [];

      for (let i = 0; i < services.length; i++) {
        for (let j = i + 1; j < services.length; j++) {
          const serviceIA = services[i]!;
          const serviceJB = services[j]!;

          const alertsA = windowAlerts.filter((a) => a.serviceId === serviceIA);
          const alertsB = windowAlerts.filter((a) => a.serviceId === serviceJB);

          // Map service IDs to coupling matrix indices through the matrix's own
          // `serviceIds` ordering. Both IDs were validated against
          // `serviceIndexMap` upfront, so the `?? 0` fallback is unreachable.
          const idxA = serviceIndexMap.get(serviceIA)!;
          const idxB = serviceIndexMap.get(serviceJB)!;

          const result = this.independenceChecker.testIndependence(
            alertsA,
            alertsB,
            coupling.matrix,
            idxA,
            idxB,
          );

          if (result.isIndependent) {
            independentPairs.push([i, j]);
          } else {
            dependentPairs.push([i, j]);
          }
        }
      }

      // Step 3: Classify alerts
      if (dependentPairs.length === 0) {
        // All independent → all coincidental
        coincidentalAlarmsList.push(...windowAlerts);
      } else {
        // Build service clusters from dependent pairs using union-find
        const serviceClusters = this.clusterServices(services, dependentPairs);

        if (serviceClusters.length === 1 && serviceClusters[0]!.length === services.length) {
          // All tightly coupled → all true alarms (common root cause)
          trueAlarmsList.push(...windowAlerts);
        } else {
          // Mixed: group by cluster
          for (const cluster of serviceClusters) {
            const clusterServices = new Set(cluster);
            const clusterAlerts = windowAlerts.filter((a) => clusterServices.has(a.serviceId));

            if (cluster.length === 1) {
              // Singleton in mixed group: could be coincidental
              coincidentalAlarmsList.push(...clusterAlerts);
            } else {
              // Multi-service cluster: grouped alarms
              groupId++;
              const timestamps = clusterAlerts.map((a) => a.timestamp);
              groupedAlarmsList.push({
                id: `group_${groupId}`,
                timeWindow: [Math.min(...timestamps), Math.max(...timestamps)],
                alerts: clusterAlerts,
                maxCouplingStrength: this.computeMaxCoupling(cluster, coupling, serviceIndexMap),
              });
            }
          }
        }
      }
    }

    // Step 4: Compute false positive reduction
    const totalAlerts = alerts.length;
    const coincidentalCount = coincidentalAlarmsList.length;
    // `totalAlerts > 0` is guaranteed: `denoise` calls `invariantNonEmpty(alerts)`
    // at the top, so the `totalAlerts > 0 ? … : 0` guard was unreachable.
    const falsePositiveReduction = coincidentalCount / totalAlerts;

    return {
      trueAlarms: trueAlarmsList,
      coincidentalAlarms: coincidentalAlarmsList,
      groupedAlarms: groupedAlarmsList,
      sparsityScore: coupling.sparsityScore,
      falsePositiveReduction,
    };
  }

  /**
   * Group alerts into time-separated windows.
   *
   * Uses a simple threshold: if the gap between consecutive alerts
   * exceeds the window size, a new window starts.
   *
   * @param alerts - Sorted alert records
   * @returns Array of alert groups within time windows
   */
  private groupByTimeWindows(alerts: readonly AlertRecord[]): readonly AlertRecord[][] {
    // No `alerts.length === 0` early-return: this private helper is only called
    // from `denoise`, which already guarantees non-empty via `invariantNonEmpty`.
    const sorted = [...alerts].sort((a, b) => a.timestamp - b.timestamp);
    const windows: AlertRecord[][] = [];
    const windowMs = 60000; // 1 minute window
    let currentWindow: AlertRecord[] = [sorted[0]!];
    let windowStart = sorted[0]!.timestamp;

    for (let i = 1; i < sorted.length; i++) {
      const alert = sorted[i]!;
      if (alert.timestamp - windowStart <= windowMs) {
        currentWindow.push(alert);
      } else {
        windows.push(currentWindow);
        currentWindow = [alert];
        windowStart = alert.timestamp;
      }
    }
    windows.push(currentWindow);

    return windows;
  }

  /**
   * Cluster services based on dependent (non-independent) pairs.
   *
   * Uses union-find to group services that have significant
   * mutual coupling in their alert patterns.
   *
   * @param services - Service IDs array
   * @param dependentPairs - Pairs of indices that are dependent
   * @returns Clusters of service IDs
   */
  private clusterServices(services: string[], dependentPairs: Array<[number, number]>): string[][] {
    const n = services.length;
    const parent = Array.from({ length: n }, (_, i) => i);

    function find(x: number): number {
      while (parent[x] !== x) {
        parent[x] = parent[parent[x]!]!;
        x = parent[x]!;
      }
      return x;
    }

    function union(a: number, b: number): void {
      const ra = find(a);
      const rb = find(b);
      if (ra !== rb) parent[ra] = rb;
    }

    for (const [i, j] of dependentPairs) {
      union(i, j);
    }

    const clusterMap = new Map<number, string[]>();
    for (let i = 0; i < n; i++) {
      const root = find(i);
      let cluster = clusterMap.get(root);
      if (!cluster) {
        cluster = [];
        clusterMap.set(root, cluster);
      }
      cluster.push(services[i]!);
    }

    return Array.from(clusterMap.values());
  }

  /**
   * Compute the maximum pairwise coupling within a service cluster.
   *
   * @param cluster - Service IDs in the cluster
   * @param coupling - Coupling sparsity matrix
   * @param serviceIndexMap - Service ID → matrix index mapping (from `coupling.serviceIds`)
   * @returns Maximum coupling strength
   */
  private computeMaxCoupling(
    cluster: string[],
    coupling: CouplingSparsityMatrix,
    serviceIndexMap: ReadonlyMap<string, number>,
  ): number {
    // No `k <= 1` early-return: `computeMaxCoupling` is only invoked from the
    // `cluster.length !== 1` (multi-service) branch of `denoise`, so every
    // cluster passed here has ≥ 2 services and the guard was unreachable.
    const k = cluster.length;
    const N = coupling.dimension;

    let maxCoupling = 0;

    for (let i = 0; i < k; i++) {
      // Every service in `cluster` was validated against `serviceIndexMap` in
      // `denoise` before clustering, so the lookup is always defined and the
      // `?? 0` fallback would be unreachable.
      const idxA = serviceIndexMap.get(cluster[i]!)!;

      for (let j = i + 1; j < k; j++) {
        const idxB = serviceIndexMap.get(cluster[j]!)!;

        // `idxA`/`idxB` are both in [0, N) (they come from `serviceIds`, which
        // has exactly N entries), so `idxA * N + idxB` is always in [0, N²) and
        // the `?? 0` fallback was unreachable.
        const c = Math.abs(coupling.matrix[idxA * N + idxB]!);
        if (c > maxCoupling) {
          maxCoupling = c;
        }
      }
    }

    return maxCoupling;
  }
}
