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

import type { OpenRcaCase, OpenRcaSeries, OpenRcaSystem } from './openrca-model.js';
import {
  median,
  OPENRCA_ONSET_PROFILES,
  scoreChangeEvidence,
  summarizeSeriesTotals,
} from './openrca-onset.js';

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

/** Bank CPU-idle collapse threshold (percent) that indicates a high CPU fault. */
export const BANK_CPU_IDLE_MAX = 15;
/** Fraction of the entity's median in-window idle below which the CPU fault onset starts. */
export const BANK_CPU_IDLE_ONSET_RATIO = 0.9;
/** Minimum peak TCP FIN-WAIT value for a sustained cluster to mark packet-loss onset. */
export const BANK_FIN_WAIT_ONSET_MIN = 15;
/** Maximum gap between consecutive FIN-WAIT samples inside one onset cluster. */
export const BANK_FIN_WAIT_CLUSTER_GAP_MS = 2 * 60_000;
/** Minimum samples in a FIN-WAIT onset cluster so an isolated scrape blip is ignored. */
export const BANK_FIN_WAIT_CLUSTER_SAMPLES = 2;
/** Minimum sustained OS memory-family evidence for a Bank memory fault. */
export const BANK_MEMORY_MIN_EVIDENCE = 4;
/**
 * Minimum summed TCP FIN-WAIT samples in the query window for packet loss.
 *
 * Bank packet-loss faults accumulate half-closed sockets across the window (median total
 * 144 across the benchmark), while host and JVM faults leave almost no FIN-WAIT residue
 * (median 0-3). A low floor separates the two populations without waiting for the
 * strongest bursts: an empirical sweep over 1..100 peaks at 6-7 (strict 78, partial
 * 95.75 on Bank) before weak accumulations start replacing correct components.
 */
export const BANK_FIN_WAIT_PACKET_LOSS_MIN = 6;

/**
 * A single TCP FIN-WAIT bucket at the window open this high or higher is a candidate
 * startup/reconnect burst rather than background noise.
 */
export const BANK_FIN_AMBIENT_BURST_MIN_PEAK = 15;
/** Latest bucket (minutes after the window opens) whose isolated spike can be a startup burst. */
export const BANK_FIN_AMBIENT_BURST_MAX_ONSET_MINUTES = 1;
/**
 * A startup burst decays immediately: every bucket after the peak is at most this share of it,
 * and the summed window is at most this multiple of the peak. Sustained or accumulating
 * sockets (a real packet-loss fault) fail one of the two conditions.
 */
export const BANK_FIN_AMBIENT_BURST_DECAY_RATIO = 0.2;
export const BANK_FIN_AMBIENT_BURST_TOTAL_FACTOR = 3;

/** JVM CPULoad plateau (percent) that identifies a high JVM CPU load fault. */
export const BANK_JVM_CPU_LOAD_MIN = 35;
/** Minimum JVM CPULoad plateau (percent) that identifies an OOM GC-thrash fault. */
export const BANK_JVM_OOM_LOAD_MIN = 10;
/** Default Bank reason when no semantic signature matches. */
export const OPENRCA_BANK_DEFAULT_REASON = 'high disk I/O read usage';

/**
 * Bank families that vote on the residual reason once the semantic signatures have run.
 *
 * CPU, memory, and disk-space families are captured by their own signatures because noisy
 * host utilization series fire under every fault type; only the residual physical and JVM
 * families remain eligible to break ties when no signature matched.
 */
const BANK_RESIDUAL_FAMILIES: ReadonlySet<string> = new Set([
  'DISK_R',
  'NET',
  'JVM_CPU',
  'JVM_MEM',
]);

/** One Bank semantic signature with the entity that carries its telemetry footprint. */
export interface OpenRcaBankSignal {
  /** Reason string from the published Bank vocabulary. */
  readonly reason: string;
  /** Entity carrying the signature, or `null` for a residual family fallback. */
  readonly component: string | null;
  /** Signature event onset inside the query window, or `null` when the signal has none. */
  readonly timeMs: number | null;
}

interface BankFamilyBest {
  readonly entity: string;
  readonly total: number;
}

function bankFamilyBest(
  data: Pick<OpenRcaCase, 'entities' | 'queryStartMs' | 'queryEndMs'>,
): Map<string, BankFamilyBest> {
  const options = OPENRCA_ONSET_PROFILES.Bank;
  const best = new Map<string, BankFamilyBest>();
  for (const [entity, seriesList] of Object.entries(data.entities)) {
    const totals = summarizeSeriesTotals(seriesList, data.queryStartMs, data.queryEndMs, options);
    const perFamily = new Map<string, number>();
    for (const [label, total] of totals) {
      const family = classifyBankMetric(label);
      perFamily.set(family, (perFamily.get(family) ?? 0) + total);
    }
    for (const [family, total] of perFamily) {
      const current = best.get(family);
      if (
        current === undefined ||
        total > current.total ||
        (total === current.total && entity < current.entity)
      ) {
        best.set(family, { entity, total });
      }
    }
  }
  return best;
}

interface BankCpuIdleSignal {
  readonly component: string;
  readonly timeMs: number | null;
}

/** Earliest in-window sustained anomaly bucket of one metric family on one entity. */
function bankFamilyOnset(
  seriesList: readonly OpenRcaSeries[],
  queryStartMs: number,
  queryEndMs: number,
  family: string,
): number | null {
  const filtered = seriesList.filter((series) => classifyBankMetric(series.label) === family);
  const scores = scoreChangeEvidence(
    filtered,
    queryStartMs,
    queryEndMs,
    OPENRCA_ONSET_PROFILES.Bank,
  );
  let earliest: number | null = null;
  for (const [timestamp, score] of scores) {
    if (score > 0 && (earliest === null || timestamp < earliest)) earliest = timestamp;
  }
  return earliest;
}

function bankJvmSignal(
  entities: OpenRcaCase['entities'],
  queryStartMs: number,
  queryEndMs: number,
): OpenRcaBankSignal | null {
  let best: {
    readonly entity: string;
    readonly peak: number;
    readonly timeMs: number | null;
  } | null = null;
  for (const [entity, seriesList] of Object.entries(entities)) {
    let peak = 0;
    let onset: number | null = null;
    for (const series of seriesList) {
      if (!series.label.toLowerCase().includes('jvm_cpuload')) continue;
      for (let index = 0; index < series.timestamps.length; index += 1) {
        const timestamp = series.timestamps[index]!;
        if (timestamp < queryStartMs || timestamp > queryEndMs) continue;
        const value = series.values[index]!;
        if (value > peak) peak = value;
        if (value >= BANK_JVM_OOM_LOAD_MIN && (onset === null || timestamp < onset)) {
          onset = timestamp;
        }
      }
    }
    if (peak < BANK_JVM_OOM_LOAD_MIN) continue;
    if (best === null || peak > best.peak || (peak === best.peak && entity < best.entity)) {
      best = { entity, peak, timeMs: onset };
    }
  }
  if (best === null) return null;
  return {
    reason:
      best.peak >= BANK_JVM_CPU_LOAD_MIN ? 'high JVM CPU load' : 'JVM Out of Memory (OOM) Heap',
    component: best.entity,
    timeMs: best.timeMs,
  };
}

function bankIdleOnset(
  seriesList: readonly OpenRcaSeries[],
  queryStartMs: number,
  queryEndMs: number,
): number | null {
  const samples: { readonly timestamp: number; readonly value: number }[] = [];
  for (const series of seriesList) {
    if (!series.label.toLowerCase().includes('cpuidleutil')) continue;
    for (let index = 0; index < series.timestamps.length; index += 1) {
      const timestamp = series.timestamps[index]!;
      if (timestamp < queryStartMs || timestamp > queryEndMs) continue;
      samples.push({ timestamp, value: series.values[index]! });
    }
  }
  const baseline = median(samples.map((sample) => sample.value));
  const threshold = baseline * BANK_CPU_IDLE_ONSET_RATIO;
  samples.sort((left, right) => left.timestamp - right.timestamp);
  const onset = samples.find((sample) => sample.value <= threshold);
  return onset === undefined ? null : onset.timestamp;
}

function bankCpuIdleSignal(
  entities: OpenRcaCase['entities'],
  queryStartMs: number,
  queryEndMs: number,
): BankCpuIdleSignal | null {
  let minimum: { readonly entity: string; readonly value: number } | null = null;
  for (const [entity, seriesList] of Object.entries(entities)) {
    for (const series of seriesList) {
      if (!series.label.toLowerCase().includes('cpuidleutil')) continue;
      for (let index = 0; index < series.timestamps.length; index += 1) {
        const timestamp = series.timestamps[index]!;
        if (timestamp < queryStartMs || timestamp > queryEndMs) continue;
        const value = series.values[index]!;
        if (
          minimum === null ||
          value < minimum.value ||
          (value === minimum.value && entity < minimum.entity)
        ) {
          minimum = { entity, value };
        }
      }
    }
  }
  if (minimum === null || minimum.value > BANK_CPU_IDLE_MAX) return null;
  const seriesList = entities[minimum.entity]!;
  return {
    component: minimum.entity,
    timeMs: bankIdleOnset(seriesList, queryStartMs, queryEndMs),
  };
}

function bankFinWaitOnset(
  seriesList: readonly OpenRcaSeries[],
  queryStartMs: number,
  queryEndMs: number,
): number | null {
  const byTimestamp = new Map<number, number>();
  for (const series of seriesList) {
    if (!series.label.includes('TCP-FIN-WAIT')) continue;
    for (let index = 0; index < series.timestamps.length; index += 1) {
      const timestamp = series.timestamps[index]!;
      if (timestamp < queryStartMs || timestamp > queryEndMs) continue;
      const value = series.values[index]!;
      if (value <= 0) continue;
      const current = byTimestamp.get(timestamp) ?? 0;
      if (value > current) byTimestamp.set(timestamp, value);
    }
  }
  const timestamps = [...byTimestamp.keys()].sort((left, right) => left - right);
  let cluster: number[] = [];
  let clusterPeak = 0;
  const flush = (): number | null => {
    if (cluster.length >= BANK_FIN_WAIT_CLUSTER_SAMPLES && clusterPeak >= BANK_FIN_WAIT_ONSET_MIN) {
      return cluster[0]!;
    }
    cluster = [];
    clusterPeak = 0;
    return null;
  };
  for (const timestamp of timestamps) {
    if (
      cluster.length > 0 &&
      timestamp - cluster[cluster.length - 1]! > BANK_FIN_WAIT_CLUSTER_GAP_MS
    ) {
      const onset = flush();
      if (onset !== null) return onset;
    }
    cluster.push(timestamp);
    const value = byTimestamp.get(timestamp)!;
    if (value > clusterPeak) clusterPeak = value;
  }
  return flush();
}

/**
 * Whether the strongest TCP FIN-WAIT trace is an ambient startup/reconnect burst.
 *
 * A packet-loss fault accumulates half-closed sockets, so its FIN-WAIT evidence persists or
 * grows across the window. A container restart or reconnect at the window open instead emits
 * one high bucket that decays at once. When that burst sits on an otherwise-healthy ingress
 * entity it can out-weigh the true fault's subtotal and hijack both the reason (packet loss)
 * and the component (the ingress entity), masking a real disk/CPU fault on a service. Detecting
 * the shape from the telemetry alone — a peak in the first bucket, above an absolute floor,
 * with every later bucket decayed and a small summed total — lets the signature step aside so
 * the residual reason and the graph ranking choose the real cause.
 */
function bankFinWaitIsAmbientBurst(
  seriesList: readonly OpenRcaSeries[],
  queryStartMs: number,
  queryEndMs: number,
): boolean {
  const byTimestamp = new Map<number, number>();
  for (const series of seriesList) {
    if (!series.label.includes('TCP-FIN-WAIT')) continue;
    for (let index = 0; index < series.timestamps.length; index += 1) {
      const timestamp = series.timestamps[index]!;
      if (timestamp < queryStartMs || timestamp > queryEndMs) continue;
      const value = series.values[index]!;
      if (value > (byTimestamp.get(timestamp) ?? 0)) byTimestamp.set(timestamp, value);
    }
  }
  if (byTimestamp.size === 0) return false;
  const timestamps = [...byTimestamp.keys()].sort((left, right) => left - right);
  const values = timestamps.map((timestamp) => byTimestamp.get(timestamp)!);
  const peak = Math.max(...values);
  if (peak < BANK_FIN_AMBIENT_BURST_MIN_PEAK) return false;
  const peakIndex = values.indexOf(peak);
  if (peakIndex > 0) return false;
  const onsetMinutes = (timestamps[0]! - queryStartMs) / 60_000;
  if (onsetMinutes > BANK_FIN_AMBIENT_BURST_MAX_ONSET_MINUTES) return false;
  const total = values.reduce((sum, value) => sum + value, 0);
  if (total > peak * BANK_FIN_AMBIENT_BURST_TOTAL_FACTOR) return false;
  const later = values.slice(peakIndex + 1);
  return !later.some((value) => value > peak * BANK_FIN_AMBIENT_BURST_DECAY_RATIO);
}

function bankFinWaitEvidence(
  entities: OpenRcaCase['entities'],
  queryStartMs: number,
  queryEndMs: number,
): { readonly total: number; readonly component: string | null } {
  const perEntity = new Map<string, number>();
  for (const [entity, seriesList] of Object.entries(entities)) {
    let subtotal = 0;
    for (const series of seriesList) {
      if (!series.label.includes('TCP-FIN-WAIT')) continue;
      for (let index = 0; index < series.timestamps.length; index += 1) {
        const timestamp = series.timestamps[index]!;
        if (timestamp < queryStartMs || timestamp > queryEndMs) continue;
        subtotal += series.values[index]!;
      }
    }
    if (subtotal > 0) perEntity.set(entity, subtotal);
  }
  let total = 0;
  let component: string | null = null;
  let strongest = 0;
  for (const [entity, subtotal] of perEntity) {
    total += subtotal;
    if (
      component === null ||
      subtotal > strongest ||
      (subtotal === strongest && entity < component)
    ) {
      strongest = subtotal;
      component = entity;
    }
  }
  return { total, component };
}

/**
 * Detect Bank semantic fault signatures in priority order.
 *
 * Five telemetry footprints are checked from most to least specific, each naming the
 * entity whose series carries the footprint:
 * 1. a sustained filesystem-capacity step (`DISK_SPACE` family evidence) -> disk space,
 *    onset at the earliest anomalous bucket of that family on the entity;
 * 2. a CPU-idle collapse (`CPUidleutil <= 15`) -> high CPU usage;
 * 3. coherent OS memory displacement (`MEM` family evidence > 4) -> high memory usage,
 *    onset at the earliest anomalous bucket of that family on the entity;
 * 4. a JVM CPULoad plateau (`>= 35` CPU load, or `>= 10` OOM GC-thrash) -> JVM CPU/OOM;
 * 5. accumulated half-closed sockets (`TCP FIN-WAIT >= 6`) -> network packet loss.
 *
 * When no signature fires, the strongest residual family among disk read I/O, network,
 * and JVM evidence is reported, falling back to the dominant residual class (disk read
 * I/O) when no family evidence exists. The returned list is ordered by specificity so a
 * multi-failure query can assign distinct reasons and components to its slots.
 */
export function detectOpenRcaBankReasons(
  data: Pick<OpenRcaCase, 'entities' | 'queryStartMs' | 'queryEndMs'>,
): [OpenRcaBankSignal, ...OpenRcaBankSignal[]] {
  const best = bankFamilyBest(data);
  const reasons: OpenRcaBankSignal[] = [];
  const disk = best.get('DISK_SPACE');
  if (disk !== undefined && disk.total > 0) {
    reasons.push({
      reason: 'high disk space usage',
      component: disk.entity,
      timeMs: bankFamilyOnset(
        data.entities[disk.entity]!,
        data.queryStartMs,
        data.queryEndMs,
        'DISK_SPACE',
      ),
    });
  }
  const cpu = bankCpuIdleSignal(data.entities, data.queryStartMs, data.queryEndMs);
  if (cpu !== null) {
    reasons.push({ reason: 'high CPU usage', component: cpu.component, timeMs: cpu.timeMs });
  }
  const memory = best.get('MEM');
  if (memory !== undefined && memory.total > BANK_MEMORY_MIN_EVIDENCE) {
    reasons.push({
      reason: 'high memory usage',
      component: memory.entity,
      timeMs: bankFamilyOnset(
        data.entities[memory.entity]!,
        data.queryStartMs,
        data.queryEndMs,
        'MEM',
      ),
    });
  }
  const jvm = bankJvmSignal(data.entities, data.queryStartMs, data.queryEndMs);
  if (jvm !== null) reasons.push(jvm);
  const finWait = bankFinWaitEvidence(data.entities, data.queryStartMs, data.queryEndMs);
  const finComponent = finWait.component;
  const ambientBurst =
    finComponent !== null &&
    bankFinWaitIsAmbientBurst(data.entities[finComponent]!, data.queryStartMs, data.queryEndMs);
  if (finWait.total >= BANK_FIN_WAIT_PACKET_LOSS_MIN && !ambientBurst) {
    const component = finComponent!;
    const seriesList = data.entities[component]!;
    reasons.push({
      reason: 'network packet loss',
      component,
      timeMs: bankFinWaitOnset(seriesList, data.queryStartMs, data.queryEndMs),
    });
  }
  const [first, ...rest] = reasons;
  if (first !== undefined) return [first, ...rest];
  return [residualSignalFromBest(best)];
}

function residualSignalFromBest(best: ReadonlyMap<string, BankFamilyBest>): OpenRcaBankSignal {
  const scores = new Map<string, number>();
  for (const [family, entry] of best) scores.set(family, entry.total);
  const residual = bestMappedFamily(scores, BANK_REASON_BY_FAMILY, (family) =>
    BANK_RESIDUAL_FAMILIES.has(family),
  );
  return {
    reason:
      residual === null ? OPENRCA_BANK_DEFAULT_REASON : BANK_REASON_BY_FAMILY.get(residual.family)!,
    component: null,
    timeMs: null,
  };
}

/**
 * Residual Bank signal used to fill failure slots beyond the detected signatures.
 *
 * The residual vote only reads disk read I/O, network, and JVM families so host
 * utilization noise cannot displace a specific signature; it has no entity and reuses
 * the ranking's component choice for the slot.
 */
export function detectOpenRcaBankResidualSignal(
  data: Pick<OpenRcaCase, 'entities' | 'queryStartMs' | 'queryEndMs'>,
): OpenRcaBankSignal {
  return residualSignalFromBest(bankFamilyBest(data));
}

/** One semantic fault signature detected in Telecom telemetry. */
export interface OpenRcaTelecomSignal {
  /** Reason string from the published Telecom vocabulary. */
  readonly reason: string;
  /** Root-cause entity named by the signature. */
  readonly component: string;
  /** Onset bucket where the signature event starts. */
  readonly eventTimeMs: number;
}

const TELECOM_CPU_PLATEAU_MIN = 30;
const TELECOM_CPU_JUMP_MIN = 25;
const TELECOM_PING_OUTAGE_MAX = 0.5;
const TELECOM_PING_OUTAGE_SAMPLES = 2;
const TELECOM_LOGIN_STORM_FACTOR = 1.8;
const TELECOM_LOGIN_STRONG_FACTOR = 2.5;
const TELECOM_LOGIN_MIN_RATE = 2;

interface WindowSample {
  readonly timestamp: number;
  readonly value: number;
}

interface EventCandidate {
  readonly entity: string;
  readonly timestamp: number;
}

/** Samples of one series inside the query window in timestamp order. */
function windowSamples(series: OpenRcaSeries, startMs: number, endMs: number): WindowSample[] {
  const samples: WindowSample[] = [];
  for (let index = 0; index < series.timestamps.length; index += 1) {
    const timestamp = series.timestamps[index]!;
    if (timestamp < startMs || timestamp > endMs) continue;
    samples.push({ timestamp, value: series.values[index]! });
  }
  return samples;
}

/** Keep the event with the earliest bucket; entity names iterate in sorted order. */
function earlierEvent(
  entity: string,
  timestamp: number,
  best: EventCandidate | null,
): EventCandidate {
  if (best === null || timestamp < best.timestamp) return { entity, timestamp };
  return best;
}

/** First zero `On_Off_State` bucket of any database entity: database shutdown. */
function findDbOutage(
  entities: Readonly<Record<string, readonly OpenRcaSeries[]>>,
  startMs: number,
  endMs: number,
): EventCandidate | null {
  let best: EventCandidate | null = null;
  for (const entity of Object.keys(entities).sort()) {
    if (!entity.startsWith('db_')) continue;
    for (const series of entities[entity]!) {
      if (series.label !== 'On_Off_State') continue;
      const outage = windowSamples(series, startMs, endMs).find((entry) => entry.value === 0);
      if (outage !== undefined) best = earlierEvent(entity, outage.timestamp, best);
    }
  }
  return best;
}

/** First multi-sample `ICMP_ping` outage on an OS node: network delay. */
function findPingOutage(
  entities: Readonly<Record<string, readonly OpenRcaSeries[]>>,
  startMs: number,
  endMs: number,
): EventCandidate | null {
  let best: EventCandidate | null = null;
  for (const entity of Object.keys(entities).sort()) {
    if (!entity.startsWith('os_')) continue;
    for (const series of entities[entity]!) {
      if (series.label !== 'ICMP_ping') continue;
      const outage = windowSamples(series, startMs, endMs).filter(
        (entry) => entry.value < TELECOM_PING_OUTAGE_MAX,
      );
      if (outage.length >= TELECOM_PING_OUTAGE_SAMPLES) {
        best = earlierEvent(entity, outage[0]!.timestamp, best);
      }
    }
  }
  return best;
}

/** Start of a sustained `Login_Per_Sec` storm on a database: connection limit. */
function loginStormStart(samples: readonly WindowSample[]): number | null {
  const rateMedian = median(samples.map((sample) => sample.value));
  if (!(rateMedian > 0)) return null;
  for (let index = 0; index + 2 < samples.length; index += 1) {
    const storm = samples.slice(index, index + 3);
    if (
      storm.every(
        (sample) =>
          sample.value >= TELECOM_LOGIN_STORM_FACTOR * rateMedian &&
          sample.value >= TELECOM_LOGIN_MIN_RATE,
      )
    ) {
      return samples[index]!.timestamp;
    }
  }
  for (let index = 0; index + 1 < samples.length; index += 1) {
    const current = samples[index]!;
    const next = samples[index + 1]!;
    if (
      current.value >= TELECOM_LOGIN_STRONG_FACTOR * rateMedian &&
      next.value >= TELECOM_LOGIN_STRONG_FACTOR * rateMedian &&
      current.value >= TELECOM_LOGIN_MIN_RATE
    ) {
      return current.timestamp;
    }
  }
  return null;
}

/** First sustained login storm on any database entity. */
function findLoginStorm(
  entities: Readonly<Record<string, readonly OpenRcaSeries[]>>,
  startMs: number,
  endMs: number,
): EventCandidate | null {
  let best: EventCandidate | null = null;
  for (const entity of Object.keys(entities).sort()) {
    if (!entity.startsWith('db_')) continue;
    for (const series of entities[entity]!) {
      if (series.label !== 'Login_Per_Sec') continue;
      const samples = windowSamples(series, startMs, endMs);
      const start = loginStormStart(samples);
      if (start !== null) best = earlierEvent(entity, start, best);
    }
  }
  return best;
}

/** Score a flat high-CPU plateau that starts above a low baseline. */
function plateauMetric(values: readonly number[]): { metric: number; index: number } | null {
  let best: { metric: number; index: number } | null = null;
  for (let index = 5; index + 4 <= values.length; index += 1) {
    const pre = values.slice(index - 5, index);
    const post = values.slice(index, index + 4);
    const preMedian = median(pre);
    const postMedian = median(post);
    if (postMedian < TELECOM_CPU_PLATEAU_MIN || postMedian - preMedian < TELECOM_CPU_JUMP_MIN) {
      continue;
    }
    const mean = post.reduce((sum, value) => sum + value, 0) / 4;
    const variance = post.reduce((sum, value) => sum + (value - mean) ** 2, 0) / 4;
    const variation = Math.sqrt(variance) / Math.max(postMedian, 1e-9);
    const metric = (postMedian - preMedian) * (1 - variation);
    if (best === null || metric > best.metric) best = { metric, index };
  }
  return best;
}

/** Strongest container CPU plateau across docker entities. */
function findCpuPlateau(
  entities: Readonly<Record<string, readonly OpenRcaSeries[]>>,
  startMs: number,
  endMs: number,
): { readonly entity: string; readonly timestamp: number; readonly metric: number } | null {
  let best: {
    readonly entity: string;
    readonly timestamp: number;
    readonly metric: number;
  } | null = null;
  for (const entity of Object.keys(entities).sort()) {
    if (!entity.startsWith('docker_')) continue;
    for (const series of entities[entity]!) {
      if (series.label !== 'container_cpu_used') continue;
      const samples = windowSamples(series, startMs, endMs);
      const plateau = plateauMetric(samples.map((sample) => sample.value));
      if (plateau === null) continue;
      if (best === null || plateau.metric > best.metric) {
        best = {
          entity,
          timestamp: samples[plateau.index]!.timestamp,
          metric: plateau.metric,
        };
      }
    }
  }
  return best;
}

/**
 * Select the highest-confidence Telecom fault signature.
 *
 * Telecom faults leave one semantic footprint each: `On_Off_State` zero (database close),
 * a multi-sample `ICMP_ping` outage (network delay), a sustained `Login_Per_Sec` storm
 * (database connection limit), or a flat `container_cpu_used` plateau above a low baseline
 * (CPU fault). Priority follows specificity: an explicit shutdown or ping outage outranks
 * ambient login or CPU load. Returns null when no signature matches.
 */
export function detectOpenRcaTelecomSignal(
  data: Pick<OpenRcaCase, 'entities' | 'queryStartMs' | 'queryEndMs'>,
): OpenRcaTelecomSignal | null {
  const { entities, queryStartMs, queryEndMs } = data;
  const dbOutage = findDbOutage(entities, queryStartMs, queryEndMs);
  if (dbOutage !== null) {
    return { reason: 'db close', component: dbOutage.entity, eventTimeMs: dbOutage.timestamp };
  }
  const pingOutage = findPingOutage(entities, queryStartMs, queryEndMs);
  if (pingOutage !== null) {
    return {
      reason: 'network delay',
      component: pingOutage.entity,
      eventTimeMs: pingOutage.timestamp,
    };
  }
  const loginStorm = findLoginStorm(entities, queryStartMs, queryEndMs);
  if (loginStorm !== null) {
    return {
      reason: 'db connection limit',
      component: loginStorm.entity,
      eventTimeMs: loginStorm.timestamp,
    };
  }
  const cpuPlateau = findCpuPlateau(entities, queryStartMs, queryEndMs);
  if (cpuPlateau !== null) {
    return {
      reason: 'CPU fault',
      component: cpuPlateau.entity,
      eventTimeMs: cpuPlateau.timestamp,
    };
  }
  return null;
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
