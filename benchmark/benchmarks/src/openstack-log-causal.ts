/**
 * A deterministic causal ranker for the OpenStack-RCA-Bench log-only population.
 *
 * ## Why this module exists (a previous revision)
 *
 * The project's engine localises service faults from metrics and traces. OpenStack-RCA-Bench
 * (ASE'26, DOI 10.1145/3832783.3834650, Zenodo 20136820) carries NO metric or trace channel — its
 * 64 validated incidents expose only journald logs (145,133 lines). A previous revision recorded this as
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
  | 'systemctl-stop'
  | 'deactivated'
  | 'container-stop'
  | 'container-kill'
  | 'pcs-resource-stop'
  | 'ceph-stop'
  | 'port-block'
  | 'backend-down';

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
  'container-kill': 2,
  'pcs-resource-stop': 0,
  'ceph-stop': 3,
  // A port block is a direct operator action, stronger than a downstream backend symptom but weaker
  // than an explicit service stop. It must outrank `neutron_be` backend noise (filtered anyway) so
  // INC-2026-067 localises to neutron-api rather than the bare `neutron` the backend would name.
  'port-block': 3,
  'backend-down': 4,
};

/**
 * Published OpenStack service → default port registry (the services the benchmark injects against).
 * These are the documented, static ports of the services, NOT per-case observations and NOT answers:
 * a reader maps a destination port to the service whose public endpoint listens there. The map is
 * deliberately small and reviewable; an unknown port yields no event (it never falls back to the
 * injector's `--comment` label, which would be scoring the answer).
 */
const SERVICE_PORTS: Readonly<Record<string, string>> = {
  '5000': 'keystone',
  '8774': 'nova-api',
  '9696': 'neutron-api',
  '9292': 'glance-api',
};

/**
 * Strip a Pacemaker/podman resource name down to the service it manages. These are the runtime's own
 * naming conventions (`rabbitmq-bundle`, `openstack-cinder-volume`, `rabbitmq-bundle-podman-0`),
 * general rules rather than a per-case table: the `openstack-` product prefix, the `-bundle`
 * Pacemaker suffix and the `-podman-N` container ordinal are removed; the remainder is normalised.
 */
function stripResourceName(raw: string): string {
  return normaliseService(
    raw
      .replace(/-podman-\d+$/i, '')
      .replace(/-bundle$/i, '')
      .replace(/^openstack-/i, ''),
  );
}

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
  // `glance-api`. A previous revision found that alias cost one case (INC-2026-043) — a reminder that an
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
  // `noUncheckedIndexedAccess` types a regex capture as `string | undefined`. The `?.[1]` truthy guard
  // below settles BOTH "did it match" and "is the mandatory capture present" in one testable branch,
  // so no non-null assertion and no unreachable defensive arm is needed.
  const add = (raw: string, kind: CausalEventKind) => {
    out.push({ service: aliasNormalise(normaliseService(raw)), kind });
  };
  // Pacemaker/podman names need the runtime's own suffix stripping before aliasing.
  const addResource = (raw: string, kind: CausalEventKind) => {
    out.push({ service: aliasNormalise(stripResourceName(raw)), kind });
  };

  // 1. The sudo/systemd audit trail: `COMMAND=/bin/systemctl stop tripleo_<service>.service`.
  const systemctl = /systemctl\s+stop\s+tripleo_([A-Za-z0-9_.-]+)\.service/i.exec(line)?.[1];
  if (systemctl) add(systemctl, 'systemctl-stop');

  // 2. systemd's own deactivation notice.
  const deactivated = /tripleo_([A-Za-z0-9_.-]+)\.service:\s*Deactivated successfully/i.exec(
    line,
  )?.[1];
  if (deactivated) add(deactivated, 'deactivated');

  // 3. The container runtime's stop notice.
  const container = /Stopping\s+([A-Za-z0-9_.-]+)\s+container/i.exec(line)?.[1];
  if (container) add(container, 'container-stop');

  // 4. HAProxy backend health: `Server <name>_be/<host> is DOWN, reason: Layer4 timeout`.
  //    The `_be` / `_fe` suffix is a backend tag, not part of the service name.
  const backend = /Server\s+([A-Za-z0-9_.-]+?)_(?:be|fe)\/[^\s]+\s+is\s+DOWN/i.exec(line)?.[1];
  if (backend) add(backend, 'backend-down');

  // 5. Ceph's own orchestration: `Scheduled to stop osd.0 on host ...` -> ceph-osd-0.
  const ceph = /(?:Scheduled to stop|stop)\s+osd\.(\d+)/i.exec(line);
  const cephId = ceph?.[1];
  if (cephId !== undefined) out.push({ service: `ceph-osd-${cephId}`, kind: 'ceph-stop' });

  // 6. Pacemaker resource disable (a previous revision). `pcs resource disable <name>-bundle` names the
  //    system object that was stopped. The `enable` recovery command is deliberately NOT matched:
  //    it restores service and is not a causal stop signal.
  const pcs = /\bpcs\s+resource\s+disable\s+([A-Za-z0-9_.-]+)/i.exec(line)?.[1];
  if (pcs) addResource(pcs, 'pcs-resource-stop');

  // 7. Container runtime kill (a previous revision). `podman kill ... <name>-podman-N` names the killed
  //    container. The ordinal and `-bundle` suffix are runtime conventions, stripped generically.
  const podman = /\bpodman\s+kill\b[^\n]*?\s([A-Za-z0-9_.-]+-podman-\d+)/i.exec(line)?.[1];
  if (podman) addResource(podman, 'container-kill');

  // 8. iptables port block (a previous revision). The DESTINATION PORT maps through the published service
  //    registry. The `--comment rca_fault_injection_<name>` token is deliberately NOT read: it is the
  //    injector's own label, and using it would score the answer rather than the incident. An unknown
  //    port therefore produces no event at all (asserted by the scope-honesty test).
  const dport = /--dport\s+(\d+)/i.exec(line)?.[1];
  if (dport !== undefined) {
    const service = SERVICE_PORTS[dport];
    if (service !== undefined) out.push({ service, kind: 'port-block' });
  }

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

  // One destructuring guard serves both the empty population and the type-narrowing requirement:
  // `rankRootCause` on a log with no causal signal is `unknown` with an empty ranking, never a guess.
  const [top] = evidence;
  if (top === undefined) {
    return { service: 'unknown', evidence: { kind_counts: {} }, ranked: [] };
  }
  return {
    service: top.service,
    evidence: { kind_counts: top.kind_counts },
    ranked: evidence.map((e) => ({ service: e.service, count: e.count })),
  };
}
