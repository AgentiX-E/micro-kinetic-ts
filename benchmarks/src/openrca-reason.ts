/**
 * Deterministic root-cause reason classifier for OpenRCA ICLR'25 telemetry.
 *
 * Each system publishes a closed reason vocabulary whose entries correspond to the fault
 * a metric family measures: container CPU load shows in `container_cpu_*`, node disk
 * space in `system.disk.*`, network corruption in NIC packet-error counters. The
 * classifier groups each entity's sustained-change evidence by that semantic family,
 * aggregates the strongest entity per family, and maps the leading family onto the
 * vocabulary string the scorer matches.
 *
 * The grouping is deliberately evidence-based and label-free: it never reads the corpus's
 * scoring points. Engineering families (`mysql`, `innodb`, `redis`, database session
 * counters) are excluded because they react to load from every fault type and candidate
 * systems do not name a database fault reason for them.
 *
 * @module benchmarks/openrca-reason
 */

import type { OpenRcaCase, OpenRcaSystem } from './openrca-model.js';
import { OPENRCA_ONSET_PROFILES, summarizeSeriesTotals } from './openrca-onset.js';

/** Share of the strongest physical family that mesh error evidence must exceed. */
export const OPENRCA_MESH_ERROR_GATE = 0.5;

/** Floor for the physical-family denominator so tiny noise cannot open the mesh gate. */
export const OPENRCA_MIN_FAMILY_EVIDENCE = 1;

/** Market reason family -> published reason string. */
const MARKET_REASON_BY_FAMILY: ReadonlyMap<string, string> = new Map([
  ['C_CPU', 'container CPU load'],
  ['C_MEM', 'container memory load'],
  ['C_READ', 'container read I/O load'],
  ['C_WRITE', 'container write I/O load'],
  ['C_PROC', 'container process termination'],
  ['N_CPU', 'node CPU load'],
  ['N_MEM', 'node memory consumption'],
  ['N_READ', 'node disk read I/O consumption'],
  ['N_WRITE', 'node disk write I/O consumption'],
  ['N_SPACE', 'node disk space consumption'],
]);

/** Bank reason family -> published reason string. */
const BANK_REASON_BY_FAMILY: ReadonlyMap<string, string> = new Map([
  ['CPU', 'high CPU usage'],
  ['MEM', 'high memory usage'],
  ['DISK_R', 'high disk I/O read usage'],
  ['DISK_SPACE', 'high disk space usage'],
  ['NET', 'network latency'],
  ['JVM_CPU', 'high JVM CPU load'],
  ['JVM_MEM', 'JVM Out of Memory (OOM) Heap'],
]);

/** Market node-scoped reason families (a `node-*` root cause cannot be a container fault). */
const MARKET_NODE_FAMILIES: ReadonlySet<string> = new Set([
  'N_CPU',
  'N_MEM',
  'N_READ',
  'N_WRITE',
  'N_SPACE',
]);

/** Market container-scoped reason families (service and pod root causes). */
const MARKET_CONTAINER_FAMILIES: ReadonlySet<string> = new Set([
  'C_CPU',
  'C_MEM',
  'C_READ',
  'C_WRITE',
  'C_PROC',
]);

/**
 * Metric families that react to ambient load rather than to the injected fault.
 *
 * Database/session counters in Bank and Telecom, service-mesh control-plane load and
 * JVM runtime counters in Market, and unparsed labels change under every fault type.
 * They are excluded from anomaly-based component ranking and onset selection so an
 * unrelated high-cardinality entity cannot dominate the candidate ordering; the reason
 * classifier still reads them (the mesh-error gate uses `MESH_ERR`).
 */
const ANOMALY_NOISE_FAMILIES: Readonly<Record<OpenRcaSystem, ReadonlySet<string>>> = {
  Bank: new Set(['DB', 'SESSION', 'OTHER']),
  Market: new Set(['OTHER', 'JVM', 'MESH']),
  Telecom: new Set(['DB']),
};

/** Classify one metric label for a system. */
function classifySystemMetric(system: OpenRcaSystem, label: string): string {
  if (system === 'Market') return classifyMarketMetric(label);
  if (system === 'Bank') return classifyBankMetric(label);
  return classifyTelecomMetric(label);
}

/**
 * Whether a metric label belongs to a noise family that should not drive anomaly ranking.
 *
 * Ranking sums capped per-series contributions; a high-cardinality engineering family
 * would otherwise drown the injected component's own telemetry.
 */
export function isOpenRcaAnomalyNoiseLabel(system: OpenRcaSystem, label: string): boolean {
  return ANOMALY_NOISE_FAMILIES[system].has(classifySystemMetric(system, label));
}

/** Telecom reason family -> published reason string. */
const TELECOM_REASON_BY_FAMILY: ReadonlyMap<string, string> = new Map([
  ['CPU', 'CPU fault'],
  ['NET', 'network loss'],
  ['PING', 'network delay'],
  ['CONN', 'db connection limit'],
]);

function containsAny(label: string, fragments: readonly string[]): boolean {
  return fragments.some((fragment) => label.includes(fragment));
}

/** Whether a lower-cased label lives in the `system.<family>` metric namespace. */
function isSystemFamily(lower: string, family: string): boolean {
  return lower.startsWith('system.') && lower.startsWith(family, 'system.'.length);
}

/**
 * Map one Market metric label onto its semantic family.
 *
 * Market metrics separate containers (`container_*`), nodes (`system.*`), and the Istio
 * service mesh (`istio_*`, `service:*`). Mesh error indicators include non-2xx status
 * series, while latency indicators are duration series.
 */
export function classifyMarketMetric(label: string): string {
  const lower = label.toLowerCase();
  if (lower.startsWith('container_fs_read') || lower.startsWith('container_fs_sector_read')) {
    return 'C_READ';
  }
  if (lower.startsWith('container_fs_write') || lower.startsWith('container_fs_sector_write')) {
    return 'C_WRITE';
  }
  if (lower.startsWith('container_fs_') || lower.startsWith('container_file')) return 'C_FS';
  if (lower.startsWith('container_cpu') || lower.startsWith('container_spec_cpu')) return 'C_CPU';
  if (lower.startsWith('container_memory')) return 'C_MEM';
  if (lower.startsWith('container_network')) {
    if (lower.includes('dropped')) return 'C_NETDROP';
    if (lower.includes('error')) return 'C_NETERR';
    return 'C_NET';
  }
  if (
    lower.startsWith('container_start_time') ||
    lower.startsWith('container_last_seen') ||
    containsAny(lower, [
      'container_file_descriptors',
      'container_threads',
      'container_processes',
      'container_sockets',
      'tasks_state',
    ])
  ) {
    return 'C_PROC';
  }
  if (lower.includes('retrans')) return 'N_RETRANS';
  if (
    (lower.includes('packets') && lower.includes('error')) ||
    containsAny(lower, ['in_errors', 'rcv_buf_errors', 'snd_buf_errors'])
  ) {
    return 'N_ERR';
  }
  if (lower.includes('request_duration') || lower.startsWith('service:mrt')) return 'LAT';
  if (
    lower.startsWith('service:sr') ||
    lower.startsWith('service:rr') ||
    lower.includes('.500') ||
    lower.includes('.503') ||
    (lower.includes('.0.') && lower.includes('istio'))
  ) {
    return 'MESH_ERR';
  }
  if (lower.includes('istio') || lower.startsWith('service:')) return 'MESH';
  if (isSystemFamily(lower, 'cpu') || isSystemFamily(lower, 'load')) return 'N_CPU';
  if (isSystemFamily(lower, 'mem') || isSystemFamily(lower, 'swap')) return 'N_MEM';
  if (isSystemFamily(lower, 'io.r_')) return 'N_READ';
  if (isSystemFamily(lower, 'io.w_')) return 'N_WRITE';
  if (isSystemFamily(lower, 'io')) return 'N_IO';
  if (isSystemFamily(lower, 'disk') || isSystemFamily(lower, 'fs')) return 'N_SPACE';
  if (
    isSystemFamily(lower, 'net') ||
    isSystemFamily(lower, 'tcp') ||
    isSystemFamily(lower, 'udp') ||
    lower.includes('ping')
  ) {
    return 'N_NET';
  }
  if (lower.startsWith('java') || lower.startsWith('jvm')) return 'JVM';
  return 'OTHER';
}

/**
 * Map one Bank metric label onto its semantic family.
 *
 * Export prefixes are checked first so a MySQL counter that mentions memory, network,
 * requests or threads (e.g. `Mysql-MySQL_3306_max trx lock memory bytes`,
 * `... buffer pool read requests`) cannot leak into the physical-family vote.
 * Database/Redis counters are classified as `DB` or `SESSION` so the reason vote can
 * exclude them; they change under every fault because callers keep querying the store.
 */
export function classifyBankMetric(label: string): string {
  const lower = label.toLowerCase();
  if (lower.startsWith('mysql-') || lower.startsWith('mysql_')) return 'DB';
  if (lower.startsWith('tomcat-memory')) return 'JVM_MEM';
  if (lower.startsWith('tomcat-requests')) return 'NET';
  if (lower.startsWith('tomcat-sessions')) return 'SESSION';
  if (lower.startsWith('tomcat-threads')) return 'OTHER';
  if (lower.startsWith('jvm-')) {
    if (lower.includes('cpuload')) return 'JVM_CPU';
    if (lower.includes('memory') || lower.includes('heap')) return 'JVM_MEM';
    return 'OTHER';
  }
  if (lower.includes('redis')) return 'SESSION';
  if (lower.startsWith('container-') || lower.startsWith('docker_')) {
    if (lower.includes('cpu')) return 'CPU';
    if (lower.includes('mem')) return 'MEM';
    if (lower.includes('network')) return 'NET';
    return 'OTHER';
  }
  if (lower.includes('oslinux')) {
    if (lower.includes('localdisk') || lower.includes('_dsk')) return 'DISK_R';
    if (lower.includes('filesystem') || lower.includes('_fs')) return 'DISK_SPACE';
    if (lower.includes('memory')) return 'MEM';
    if (lower.includes('cpu')) return 'CPU';
    if (lower.includes('net')) return 'NET';
    if (lower.includes('session')) return 'SESSION';
    return 'OTHER';
  }
  if (
    containsAny(lower, ['fsavailable', 'fscapacity', 'fsinode', 'fsused', 'dirsize', 'filesize'])
  ) {
    return 'DISK_SPACE';
  }
  if (
    containsAny(lower, [
      'dskread',
      'dskrtps',
      'dskbps',
      'dskwrite',
      'dskwtps',
      'dskpercentbusy',
      'dsktps',
      'dskreadwrite',
      'dskavgserv',
    ])
  ) {
    return 'DISK_R';
  }
  if (
    containsAny(lower, [
      'heapmemory',
      'jvmmemory',
      'jvmfreememory',
      'jvmmaxmemory',
      'jvmtotalmemory',
      'jvmusedmemory',
    ])
  ) {
    return 'JVM_MEM';
  }
  if (lower.includes('jvm_cpuload')) return 'JVM_CPU';
  if (containsAny(lower, ['mem', 'swap', 'cachemem'])) return 'MEM';
  if (lower.includes('cpu')) return 'CPU';
  if (
    containsAny(lower, [
      'net',
      'tcp',
      'packet',
      'request',
      'errorcount',
      'maxtime',
      'processingtime',
      'totalconn',
    ])
  ) {
    return 'NET';
  }
  if (lower.includes('session') || lower.includes('clients)') || lower.includes('keys)')) {
    return 'SESSION';
  }
  if (
    containsAny(lower, [
      'innodb',
      'mysql',
      'com ',
      'handler',
      'binlog',
      'query',
      'sort scan',
      'table',
      'thread',
    ])
  ) {
    return 'DB';
  }
  return 'OTHER';
}

/**
 * Map one Telecom metric label onto its semantic family.
 */
export function classifyTelecomMetric(label: string): string {
  const lower = label.toLowerCase();
  if (lower.includes('cpu') || lower.includes('processor_load')) return 'CPU';
  if (containsAny(lower, ['mem', 'swap', 'page'])) return 'MEM';
  if (containsAny(lower, ['disk', 'fs_', 'iowait'])) return 'DISK';
  if (lower.includes('tnsping') || lower.includes('ping')) return 'PING';
  if (containsAny(lower, ['network', 'packet', 'received', 'sent', 'queue', 'recv', 'send'])) {
    return 'NET';
  }
  if (
    containsAny(lower, [
      'sess',
      'session',
      'connect',
      'login',
      'client',
      'blocked',
      'on_off',
      'hang',
    ])
  ) {
    return 'CONN';
  }
  if (
    containsAny(lower, [
      'db',
      'tbs',
      'exec',
      'redo',
      'commit',
      'logic_read',
      'physical_read',
      'call_per_sec',
      'tps',
    ])
  ) {
    return 'DB';
  }
  return 'OTHER';
}

/**
 * Aggregate each semantic family's anomaly evidence across a case.
 *
 * Market and Bank sum the anomalous series inside one entity and then take the strongest
 * entity per family: physical faults displace a coherent group of metrics on the affected
 * component. Telecom takes the strongest single series because its node/container metric
 * sets are sparse and a single KPI carries the fault.
 */
export function familyScoresForCase(
  system: OpenRcaSystem,
  data: Pick<OpenRcaCase, 'entities' | 'queryStartMs' | 'queryEndMs'>,
): Map<string, number> {
  const options = OPENRCA_ONSET_PROFILES[system];
  const classify =
    system === 'Market'
      ? classifyMarketMetric
      : system === 'Bank'
        ? classifyBankMetric
        : classifyTelecomMetric;
  const scores = new Map<string, number>();
  const strongestPerSeries = system === 'Telecom';
  for (const seriesList of Object.values(data.entities)) {
    const totals = summarizeSeriesTotals(seriesList, data.queryStartMs, data.queryEndMs, options);
    if (strongestPerSeries) {
      for (const [label, total] of totals) {
        const family = classify(label);
        if (total > (scores.get(family) ?? 0)) scores.set(family, total);
      }
      continue;
    }
    const perEntity = new Map<string, number>();
    for (const [label, total] of totals) {
      const family = classify(label);
      perEntity.set(family, (perEntity.get(family) ?? 0) + total);
    }
    for (const [family, total] of perEntity) {
      if (total > (scores.get(family) ?? 0)) scores.set(family, total);
    }
  }
  return scores;
}

function bestMappedFamily(
  scores: ReadonlyMap<string, number>,
  mapping: ReadonlyMap<string, string>,
  accept?: (family: string) => boolean,
): { readonly family: string; readonly score: number } | null {
  let best: { readonly family: string; readonly score: number } | null = null;
  for (const family of mapping.keys()) {
    if (accept !== undefined && !accept(family)) continue;
    const score = scores.get(family) ?? 0;
    if (!(score > 0)) continue;
    if (best === null || score > best.score || (score === best.score && family < best.family)) {
      best = { family, score };
    }
  }
  return best;
}

/**
 * Choose the Market reason from family evidence.
 *
 * A `node-*` component can only carry node-level reasons, while service and pod
 * components carry container-level reasons; restricting the candidate mapping by the
 * failure's own component keeps a noisy node metric from being reported as a container
 * fault (and vice versa). When no component is supplied the full mapping is used.
 */
export function inferMarketReason(scores: ReadonlyMap<string, number>, component = ''): string {
  if (component.startsWith('node-')) {
    const best = bestMappedFamily(scores, MARKET_REASON_BY_FAMILY, (family) =>
      MARKET_NODE_FAMILIES.has(family),
    );
    return best === null ? 'node CPU load' : MARKET_REASON_BY_FAMILY.get(best.family)!;
  }
  const accept =
    component.length > 0
      ? (family: string): boolean => MARKET_CONTAINER_FAMILIES.has(family)
      : undefined;
  const best = bestMappedFamily(scores, MARKET_REASON_BY_FAMILY, accept);
  const meshErrors = scores.get('MESH_ERR') ?? 0;
  if (
    meshErrors >
    OPENRCA_MESH_ERROR_GATE * Math.max(best?.score ?? 0, OPENRCA_MIN_FAMILY_EVIDENCE)
  ) {
    return (scores.get('N_ERR') ?? 0) > 0
      ? 'container network packet corruption'
      : 'container packet loss';
  }
  return best === null ? 'container network latency' : MARKET_REASON_BY_FAMILY.get(best.family)!;
}

/** Choose the Bank reason from family evidence. */
export function inferBankReason(scores: ReadonlyMap<string, number>): string {
  const best = bestMappedFamily(scores, BANK_REASON_BY_FAMILY);
  return best === null ? 'high CPU usage' : BANK_REASON_BY_FAMILY.get(best.family)!;
}

/** Choose the Telecom reason from family evidence. */
export function inferTelecomReason(scores: ReadonlyMap<string, number>): string {
  const best = bestMappedFamily(scores, TELECOM_REASON_BY_FAMILY);
  return best === null ? 'CPU fault' : TELECOM_REASON_BY_FAMILY.get(best.family)!;
}

/** Infer the reason from precomputed family scores for one failure component. */
export function inferOpenRcaReasonFromScores(
  system: OpenRcaSystem,
  scores: ReadonlyMap<string, number>,
  component?: string,
): string {
  if (system === 'Bank') return inferBankReason(scores);
  if (system === 'Telecom') return inferTelecomReason(scores);
  return inferMarketReason(scores, component);
}

/** Infer the row's root-cause reason from its own telemetry. */
export function inferOpenRcaReason(
  system: OpenRcaSystem,
  data: Pick<OpenRcaCase, 'entities' | 'queryStartMs' | 'queryEndMs'>,
  component?: string,
): string {
  return inferOpenRcaReasonFromScores(system, familyScoresForCase(system, data), component);
}
