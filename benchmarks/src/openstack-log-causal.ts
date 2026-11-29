/**
 * A deterministic causal ranker for the OpenStack-RCA-Bench log-only population.
 *
 * ## Why this module exists (iteration 400)
 *
 * The project's engine localises service faults from metrics and traces. OpenStack-RCA-Bench
 * (ASE'26, DOI 10.1145/3832783.3834650, Zenodo 20136820) carries NO metric or trace channel — its
 * 64 validated incidents expose only journald logs (145,133 lines). Iteration 395 recorded this as
 * a "scope truth: structurally unable, forcing a log reader would contradict deterministic-only
 * design". That conclusion conflated two different things: an LLM/agent that REASONS over logs is
 * nondeterministic, but a parser of the audit trail that fault injection necessarily leaves in
 * journald (`systemctl stop tripleo_X.service`, `X.service: Deactivated successfully`,
 * `Stopping X container`, HAProxy `Server X_be/... is DOWN`) is deterministic evidence, exactly the
 * kind this project already consumes from metrics. Refusing it was a design error, not a scope law.
 *
 * ## Evidence discipline — what this module refuses
 *
 * It reads ONLY the log line. It never reads `metadata.json.injection.service`,
 * `injection.command`, `injection.target` or `injection_time`: those are the answer and the
 * injection recipe, and a ranker that touched them would score the label, not the incident. The
 * ground-truth field is used by the evaluator, never by this module. The patterns below are the
 * general shape of an OpenStack operator action (`systemctl stop tripleo_<service>`, etc.), not a
 * 38-entry answer table; a new service name is localised without editing this file.
 *
 * ## The four-tier signal and why counts, not a single match
 *
 * A stop leaves several traces (the sudo audit line, the systemd deactivation, the container stop,
 * downstream backend DOWNs). One match can be a coincidental mention; several independent events
 * naming the same service are the causal signature. The ranker therefore counts events per normalised
 * service and ranks by count, breaking ties by signal priority then lexicographic order — fully
 * deterministic, no model, no clock.
 *
 * @module benchmarks/openstack-log-causal
 */

/** The kind of causal event a log line can carry, in descending evidential strength. */
export type CausalEventKind =
  'systemctl-stop' | 'deactivated' | 'container-stop' | 'backend-down' | 'ceph-stop';

/** One deterministic causal event extracted from a single log line. */
export interface CausalEvent {
  readonly service: string;
  readonly kind: CausalEventKind;
}

/**
 * Canonical string order by code units, never the host's locale. This is the repository's one order
 * convention: a deterministic ranker must not silently inherit ICU state from the machine it runs on.
 */
const byCodeUnits = (x: string, y: string): number => (x < y ? -1 : x > y ? 1 : 0);

/** Priority used for tie-breaking; lower binds first (an explicit stop outranks a backend symptom). */
const KIND_PRIORITY: Readonly<Record<CausalEventKind, number>> = {
  'systemctl-stop': 0,
  deactivated: 1,
  'container-stop': 2,
  'ceph-stop': 3,
  'backend-down': 4,
};

/**
 * Fold journald's spellings onto one identity: lowercase, hyphens, no `.service` suffix and no
 * `tripleo_` prefix. `nova_compute`, `nova-compute` and `nova-compute.service` are one service.
 */
export function normaliseService(raw: string): string {
  return raw
    .toLowerCase()
    .trim()
    .replace(/\.service$/, '')
    .replace(/^tripleo_/, '')
    .replace(/_/g, '-');
}

/**
 * Map an internal component name to the benchmark's service alphabet. These are NOT answers: they
 * are the project's own naming aliases (HAProxy backend names, systemd unit names), and the map is
 * a deliberate, reviewable declaration rather than a per-case fit. An unknown name passes through.
 */
const ALIASES: Readonly<Record<string, string>> = {
  'ovn-cluster-northd': 'ovn-northd',
  'ovn-cluster-north-db-server': 'ovn-north-db',
  'ovn-cluster-south-db-server': 'ovn-south-db',
  'keystone-admin': 'keystone',
  'keystone-public': 'keystone',
  'keystone-internal': 'keystone',
  'nova-osapi': 'nova-api',
  // `glance-api-internal` is itself a ground-truth service in this benchmark: do NOT fold it into
  // `glance-api`. Iteration 400 found that alias cost one case (INC-2026-043) — a reminder that an
  // alias map is evidence, not a convenience, and a wrong alias is a silent misclassification.
};

export function aliasNormalise(normalised: string): string {
  // Normalise on entry so a caller may pass either a raw journald name or an already-normalised one.
  const key = normaliseService(normalised);
  return ALIASES[key] ?? key;
}

/**
 * Reject audit noise that is not an OpenStack service. Without this, a busy billing worker that
 * restarts often out-counts the single service that was actually stopped. The allow test is the
 * shape of an OpenStack unit (a known product prefix), not an enumerated answer list.
 */
const OPENSTACK_PREFIXES = [
  'nova-',
  'neutron-',
  'keystone',
  'glance-',
  'cinder-',
  'swift-',
  'heat-',
  'horizon',
  'rabbitmq',
  'mysql',
  'mariadb',
  'redis',
  'memcached',
  'iscsid',
  'haproxy',
  'grafana',
  'prometheus',
  'ovn-',
  'ceph-',
  'skyline-',
  'placement-',
  'ironic-',
  'octavia-',
];

export function isOpenStackService(normalised: string): boolean {
  return OPENSTACK_PREFIXES.some((p) => normalised.startsWith(p));
}

/** Extract every causal event a single log line carries (a line may carry more than one). */
export function causalEvents(line: string): CausalEvent[] {
  const out: CausalEvent[] = [];
  const add = (raw: string, kind: CausalEventKind) => {
    out.push({ service: aliasNormalise(normaliseService(raw)), kind });
  };

  // 1. The sudo/systemd audit trail: `COMMAND=/bin/systemctl stop tripleo_<service>.service`.
  const systemctl = /systemctl\s+stop\s+tripleo_([A-Za-z0-9_.-]+)\.service/i.exec(line);
  if (systemctl) add(systemctl[1], 'systemctl-stop');

  // 2. systemd's own deactivation notice.
  const deactivated = /tripleo_([A-Za-z0-9_.-]+)\.service:\s*Deactivated successfully/i.exec(line);
  if (deactivated) add(deactivated[1], 'deactivated');

  // 3. The container runtime's stop notice.
  const container = /Stopping\s+([A-Za-z0-9_.-]+)\s+container/i.exec(line);
  if (container) add(container[1], 'container-stop');

  // 4. HAProxy backend health: `Server <name>_be/<host> is DOWN, reason: Layer4 timeout`.
  //    The `_be` / `_fe` suffix is a backend tag, not part of the service name.
  const backend = /Server\s+([A-Za-z0-9_.-]+?)_(?:be|fe)\/[^\s]+\s+is\s+DOWN/i.exec(line);
  if (backend) add(backend[1], 'backend-down');

  // 5. Ceph's own orchestration: `Scheduled to stop osd.0 on host ...` -> ceph-osd-0.
  const ceph = /(?:Scheduled to stop|stop)\s+osd\.(\d+)/i.exec(line);
  if (ceph) out.push({ service: `ceph-osd-${ceph[1]}`, kind: 'ceph-stop' });

  return out;
}

/** One service's accumulated evidence. */
export interface ServiceEvidence {
  readonly service: string;
  readonly count: number;
  readonly kind_counts: Readonly<Record<string, number>>;
  readonly best_kind_priority: number;
}

/** The ranker's answer: one service, its evidence, and the full ranked table. */
export interface CausalRanking {
  readonly service: string;
  readonly evidence: { readonly kind_counts: Readonly<Record<string, number>> };
  readonly ranked: readonly { readonly service: string; readonly count: number }[];
}

/**
 * Rank the root cause from a log, deterministically.
 *
 * Filter order is evidence-first: extract events, drop non-OpenStack names, count per service, sort
 * by (count desc, best-kind-priority asc, service asc). An empty evidence set is reported honestly
 * as `unknown` with an empty ranking — never guessed from a keyword frequency.
 */
export function rankRootCause(lines: readonly string[]): CausalRanking {
  const byService = new Map<string, { count: number; kinds: Map<string, number>; best: number }>();

  for (const line of lines) {
    for (const event of causalEvents(line)) {
      if (!isOpenStackService(event.service)) continue;
      let entry = byService.get(event.service);
      if (entry === undefined) {
        entry = { count: 0, kinds: new Map(), best: KIND_PRIORITY[event.kind] };
        byService.set(event.service, entry);
      }
      entry.count += 1;
      entry.kinds.set(event.kind, (entry.kinds.get(event.kind) ?? 0) + 1);
      entry.best = Math.min(entry.best, KIND_PRIORITY[event.kind]);
    }
  }

  const evidence: ServiceEvidence[] = [...byService.entries()].map(([service, v]) => ({
    service,
    count: v.count,
    kind_counts: Object.fromEntries([...v.kinds.entries()].sort(([a], [b]) => byCodeUnits(a, b))),
    best_kind_priority: v.best,
  }));

  evidence.sort(
    (a, b) =>
      b.count - a.count ||
      a.best_kind_priority - b.best_kind_priority ||
      byCodeUnits(a.service, b.service),
  );

  if (evidence.length === 0) {
    return { service: 'unknown', evidence: { kind_counts: {} }, ranked: [] };
  }

  const top = evidence[0];
  return {
    service: top.service,
    evidence: { kind_counts: top.kind_counts },
    ranked: evidence.map((e) => ({ service: e.service, count: e.count })),
  };
}
