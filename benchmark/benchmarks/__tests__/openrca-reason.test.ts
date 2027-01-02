import { describe, expect, it } from 'vitest';

import type { OpenRcaCase, OpenRcaSeries } from '../src/openrca-model.js';
import { OPENRCA_ONSET_PROFILES, summarizeSeriesTotals } from '../src/openrca-onset.js';
import {
  BANK_CPU_IDLE_MAX,
  BANK_CPU_IDLE_ONSET_RATIO,
  BANK_FIN_AMBIENT_BURST_DECAY_RATIO,
  BANK_FIN_AMBIENT_BURST_MAX_ONSET_MINUTES,
  BANK_FIN_AMBIENT_BURST_MIN_PEAK,
  BANK_FIN_AMBIENT_BURST_TOTAL_FACTOR,
  BANK_FIN_WAIT_CLUSTER_GAP_MS,
  BANK_FIN_WAIT_CLUSTER_SAMPLES,
  BANK_FIN_WAIT_ONSET_MIN,
  BANK_FIN_WAIT_PACKET_LOSS_MIN,
  BANK_JVM_CPU_LOAD_MIN,
  BANK_JVM_OOM_LOAD_MIN,
  BANK_MEMORY_MIN_EVIDENCE,
  classifyBankMetric,
  classifyMarketMetric,
  classifyTelecomMetric,
  detectOpenRcaBankReasons,
  detectOpenRcaBankResidualSignal,
  detectOpenRcaTelecomSignal,
  familyScoresForCase,
  inferBankReason,
  inferMarketReason,
  inferOpenRcaReason,
  inferOpenRcaReasonFromScores,
  inferTelecomReason,
  isOpenRcaAnomalyNoiseLabel,
  OPENRCA_BANK_DEFAULT_REASON,
  OPENRCA_MESH_ERROR_GATE,
  OPENRCA_MIN_FAMILY_EVIDENCE,
} from '../src/openrca-reason.js';

const MIN = 60_000;
const BASE = 3_600_000 * 1000 + 47 * MIN;
const SERIES_START = BASE - 10 * MIN;

function makeSeries(
  pulseStartIndex: number | null,
  pulseEndIndex: number,
  label: string,
): OpenRcaSeries {
  const values = Array.from({ length: 31 }, (_, index) =>
    pulseStartIndex !== null && index >= pulseStartIndex && index <= pulseEndIndex ? 30 : 10,
  );
  return {
    label,
    values,
    timestamps: values.map((_, index) => SERIES_START + index * MIN),
  };
}

function makeCase(
  entities: Record<string, OpenRcaSeries[]>,
  overrides: Partial<OpenRcaCase> = {},
): OpenRcaCase {
  return {
    rowId: 0,
    taskIndex: 2,
    failureCount: 1,
    windowStartMs: BASE - 10 * MIN,
    windowEndMs: BASE + 20 * MIN,
    queryStartMs: BASE,
    queryEndMs: BASE + 12 * MIN,
    injectTimeMs: BASE,
    traceEdges: [],
    logs: [],
    entities,
    ...overrides,
  };
}

describe('classifyMarketMetric', () => {
  const cases: readonly (readonly [string, string])[] = [
    ['container_fs_reads./dev/vda', 'C_READ'],
    ['container_fs_sector_reads./dev/vda1', 'C_READ'],
    ['container_fs_writes./dev/vda', 'C_WRITE'],
    ['container_fs_sector_writes./dev/vda1', 'C_WRITE'],
    ['container_fs_usage_MB./dev/vda1', 'C_FS'],
    ['container_fs_limit_MB./dev/vda1', 'C_FS'],
    ['container_file_descriptors', 'C_FS'],
    ['container_cpu_usage_seconds', 'C_CPU'],
    ['container_spec_cpu', 'C_CPU'],
    ['container_memory_usage_MB', 'C_MEM'],
    ['container_network_receive_packets_dropped.eth0', 'C_NETDROP'],
    ['container_network_receive_errors.eth0', 'C_NETERR'],
    ['container_network_receive_MB.eth0', 'C_NET'],
    ['container_start_time', 'C_PROC'],
    ['container_last_seen', 'C_PROC'],
    ['container_threads', 'C_PROC'],
    ['container_processes', 'C_PROC'],
    ['container_sockets', 'C_PROC'],
    ['tasks_state', 'C_PROC'],
    ['system.net.tcp.retrans_segs', 'N_RETRANS'],
    ['system.tcp.in_segs', 'N_NET'],
    ['system.net.packets_in.error', 'N_ERR'],
    ['system.net.udp.rcv_buf_errors', 'N_ERR'],
    ['foo_packets_no_signal', 'OTHER'],
    ['foo_udp_in_errors', 'N_ERR'],
    ['foo_snd_buf_errors', 'N_ERR'],
    ['service:mrt', 'LAT'],
    ['istio_request_duration_milliseconds.http.200.', 'LAT'],
    ['service:sr', 'MESH_ERR'],
    ['service:rr', 'MESH_ERR'],
    ['istio_requests.http.500.', 'MESH_ERR'],
    ['istio_requests.http.503.', 'MESH_ERR'],
    ['istio_requests.grpc.0.2.0', 'MESH_ERR'],
    ['service:count', 'MESH'],
    ['istio_requests.http.200.', 'MESH'],
    ['system.cpu.user', 'N_CPU'],
    ['system.load.1', 'N_CPU'],
    ['system.mem.free', 'N_MEM'],
    ['system.swap.free', 'N_MEM'],
    ['system.io.r_s', 'N_READ'],
    ['system.io.w_s', 'N_WRITE'],
    ['system.io.avg_q_sz', 'N_IO'],
    ['system.disk.free', 'N_SPACE'],
    ['system.fs.inodes.free', 'N_SPACE'],
    ['system.net.bytes_rcvd', 'N_NET'],
    ['system.udp.in_datagrams', 'N_NET'],
    ['ping.can_connect', 'N_NET'],
    ['java_lang_OperatingSystem_ProcessCpuLoad', 'JVM'],
    ['jvm_threads_current', 'JVM'],
    ['unmatched_metric', 'OTHER'],
  ];

  it('maps each metric family to its semantic group', () => {
    for (const [label, family] of cases) {
      expect(classifyMarketMetric(label)).toBe(family);
    }
  });
});

describe('classifyBankMetric', () => {
  const cases: readonly (readonly [string, string])[] = [
    ['JVM-Operating System_7778_JVM_JVM_CPULoad', 'JVM_CPU'],
    ['JVM-Memory_7778_JVM_Memory_HeapMemoryUsed', 'JVM_MEM'],
    ['foo_jvmmemory', 'JVM_MEM'],
    ['foo_jvm_cpuload', 'JVM_CPU'],
    ['foo_jvmfreememory', 'JVM_MEM'],
    ['foo_jvmmaxmemory', 'JVM_MEM'],
    ['foo_jvmtotalmemory', 'JVM_MEM'],
    ['foo_jvmusedmemory', 'JVM_MEM'],
    ['OSLinux_DSKRead', 'DISK_R'],
    ['foo_dskrtps', 'DISK_R'],
    ['foo_dskbps', 'DISK_R'],
    ['OSLinux_DSKWrite', 'DISK_R'],
    ['foo_dskwtps', 'DISK_R'],
    ['OSLinux_DSKPercentBusy', 'DISK_R'],
    ['OSLinux_DSKTps', 'DISK_R'],
    ['OSLinux_DSKAvgServ', 'DISK_R'],
    ['Mysql-MySQL_3306_max trx lock memory bytes', 'DB'],
    ['Mysql-MySQL_3306_Innodb buffer pool read requests', 'DB'],
    ['Tomcat-Requests_7441_MaxTimeRequestInfo', 'NET'],
    ['Tomcat-Threads_7441_CurrentThreadCountThreadInfo', 'OTHER'],
    ['Tomcat-Sessions_7441_SESSIONActiveCounter', 'SESSION'],
    ['Tomcat-MEMORY_7441_JVMUsedMemory', 'JVM_MEM'],
    ['JVM-Threads_7778_JVM_ThreadCount_Threads', 'OTHER'],
    ['Container-DOCKER_CONTAINER_abc_CpuPercent', 'CPU'],
    ['OSLinux-OSLinux_NETWORK_ens160_NETKBTotalPerSec', 'NET'],
    ['OSLinux-OSLinux_PROCESS_PROCESS_PROCNoZombies', 'OTHER'],
    ['OSLinux_FSAvailableSpace', 'DISK_SPACE'],
    ['foo_fscapacity', 'DISK_SPACE'],
    ['OSLinux_FSInodeUsedPercent', 'DISK_SPACE'],
    ['foo_fsused', 'DISK_SPACE'],
    ['foo_dirsize', 'DISK_SPACE'],
    ['foo_filesize', 'DISK_SPACE'],
    ['Docker_CpuPercent', 'CPU'],
    ['Docker_MemUsage', 'MEM'],
    ['Docker_NetworkTxBytes', 'NET'],
    ['Docker_Foo', 'OTHER'],
    ['OSLinux_MEMORY_MEMUsedMemPerc', 'MEM'],
    ['foo_swap', 'MEM'],
    ['foo_cachemem', 'MEM'],
    ['OSLinux-CPU_CPU_CPUCpuUtil', 'CPU'],
    ['OSLinux_NETKBTotalPerSec', 'NET'],
    ['foo_tcp', 'NET'],
    ['foo_packet', 'NET'],
    ['foo_request', 'NET'],
    ['foo_errorcount', 'NET'],
    ['foo_maxtime', 'NET'],
    ['foo_processingtime', 'NET'],
    ['foo_totalconn', 'NET'],
    ['OSLinux_SESSIONActiveCounter', 'SESSION'],
    ['Redis01_keys', 'SESSION'],
    ['foo_clients)', 'SESSION'],
    ['foo_keys)', 'SESSION'],
    ['Mysql-MySQL_3306_Innodb', 'DB'],
    ['foo_mysql', 'DB'],
    ['foo_com ', 'DB'],
    ['foo_handler', 'DB'],
    ['foo_binlog', 'DB'],
    ['foo_query', 'DB'],
    ['foo_sort scan', 'DB'],
    ['foo_table', 'DB'],
    ['foo_thread', 'DB'],
    ['NtpServerTimeOffset', 'OTHER'],
  ];

  it('maps each Bank metric family to its semantic group', () => {
    for (const [label, family] of cases) {
      expect(classifyBankMetric(label)).toBe(family);
    }
  });
});

describe('classifyTelecomMetric', () => {
  const cases: readonly (readonly [string, string])[] = [
    ['CPU_Used_Pct', 'CPU'],
    ['Processor_load_1_min', 'CPU'],
    ['Memory_used_pct', 'MEM'],
    ['Swap_used_pct', 'MEM'],
    ['Page_pi', 'MEM'],
    ['Disk_rd_ios', 'DISK'],
    ['foo_fs_used', 'DISK'],
    ['foo_iowait', 'DISK'],
    ['tnsping_result_time', 'PING'],
    ['Agent_ping', 'PING'],
    ['Incoming_network_traffic', 'NET'],
    ['packet_count', 'NET'],
    ['Received_packets', 'NET'],
    ['Sent_packets', 'NET'],
    ['queue_length', 'NET'],
    ['foo_recv', 'NET'],
    ['foo_send', 'NET'],
    ['Sess_Active', 'CONN'],
    ['foo_session', 'CONN'],
    ['connected_clients', 'CONN'],
    ['Login_Per_Sec', 'CONN'],
    ['foo_client', 'CONN'],
    ['blocked_clients', 'CONN'],
    ['On_Off_State', 'CONN'],
    ['Hang', 'CONN'],
    ['db_time', 'DB'],
    ['Tbs_Used_Pct', 'DB'],
    ['Exec_Per_Sec', 'DB'],
    ['Redo_Per_Sec', 'DB'],
    ['User_Commit', 'DB'],
    ['Logic_Read_Per_Sec', 'DB'],
    ['Physical_Read_Per_Sec', 'DB'],
    ['Call_Per_Sec', 'DB'],
    ['TPS_Per_Sec', 'DB'],
    ['unknown_kpi', 'OTHER'],
  ];

  it('maps each Telecom metric family to its semantic group', () => {
    for (const [label, family] of cases) {
      expect(classifyTelecomMetric(label)).toBe(family);
    }
  });
});

describe('anomaly noise families', () => {
  it('flags ambient engineering families per system and keeps physical families', () => {
    expect(isOpenRcaAnomalyNoiseLabel('Market', 'unmatched_metric')).toBe(true);
    expect(isOpenRcaAnomalyNoiseLabel('Market', 'java_lang_OperatingSystem_ProcessCpuLoad')).toBe(
      true,
    );
    expect(isOpenRcaAnomalyNoiseLabel('Market', 'istio_requests.http.200.')).toBe(true);
    expect(isOpenRcaAnomalyNoiseLabel('Market', 'container_cpu_usage_seconds')).toBe(false);
    expect(isOpenRcaAnomalyNoiseLabel('Market', 'istio_requests.http.500.')).toBe(false);
    expect(isOpenRcaAnomalyNoiseLabel('Bank', 'Mysql-MySQL_3306_Questions')).toBe(true);
    expect(isOpenRcaAnomalyNoiseLabel('Bank', 'Redis01_keys')).toBe(true);
    expect(isOpenRcaAnomalyNoiseLabel('Bank', 'NtpServerTimeOffset')).toBe(true);
    expect(isOpenRcaAnomalyNoiseLabel('Bank', 'OSLinux_DSKRead')).toBe(false);
    expect(isOpenRcaAnomalyNoiseLabel('Telecom', 'Logic_Read_Per_Sec')).toBe(true);
    expect(isOpenRcaAnomalyNoiseLabel('Telecom', 'CPU_Used_Pct')).toBe(false);
  });
});

describe('component-scoped Market reasons', () => {
  it('restricts node components to node reasons and containers to container reasons', () => {
    const mixed = new Map([
      ['C_CPU', 100],
      ['N_CPU', 5],
    ]);
    expect(inferMarketReason(mixed, 'node-1')).toBe('node CPU load');
    expect(inferMarketReason(mixed, 'frontend-0')).toBe('container CPU load');
    expect(inferMarketReason(new Map([['OTHER', 9]]), 'node-1')).toBe('node CPU load');
    expect(
      inferMarketReason(
        new Map([
          ['N_MEM', 5],
          ['N_CPU', 5],
        ]),
        'node-1',
      ),
    ).toBe('node CPU load');
    expect(inferMarketReason(new Map([['C_CPU', 0]]), 'frontend-0')).toBe(
      'container network latency',
    );
    expect(
      inferMarketReason(
        new Map([
          ['MESH_ERR', 9],
          ['N_ERR', 1],
          ['C_CPU', 2],
        ]),
        'frontend-0',
      ),
    ).toBe('container network packet corruption');
  });

  it('uses precomputed scores and component gating through the shared helper', () => {
    const scores = new Map([
      ['C_MEM', 4],
      ['N_MEM', 2],
    ]);
    expect(inferOpenRcaReasonFromScores('Market', scores, 'node-2')).toBe(
      'node memory consumption',
    );
    expect(inferOpenRcaReasonFromScores('Market', scores, 'svc-1')).toBe('container memory load');
    expect(inferOpenRcaReasonFromScores('Bank', new Map([['NET', 2]]))).toBe('network latency');
    expect(inferOpenRcaReasonFromScores('Telecom', new Map([['PING', 2]]))).toBe('network delay');
  });
});

describe('reason inference from family scores', () => {
  it('maps every Market physical family to its published reason', () => {
    const expectations: readonly (readonly [string, string])[] = [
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
    ];
    for (const [family, reason] of expectations) {
      expect(inferMarketReason(new Map([[family, 4]]))).toBe(reason);
    }
  });

  it('opens the Market mesh gate only above the shared threshold', () => {
    expect(OPENRCA_MESH_ERROR_GATE).toBe(0.5);
    expect(OPENRCA_MIN_FAMILY_EVIDENCE).toBe(1);
    expect(inferMarketReason(new Map([['MESH_ERR', 0.5]]))).toBe('container network latency');
    expect(inferMarketReason(new Map([['MESH_ERR', 0.6]]))).toBe('container packet loss');
    expect(
      inferMarketReason(
        new Map([
          ['MESH_ERR', 9],
          ['N_ERR', 1],
        ]),
      ),
    ).toBe('container network packet corruption');
    expect(
      inferMarketReason(
        new Map([
          ['MESH_ERR', 20],
          ['C_CPU', 10],
        ]),
      ),
    ).toBe('container packet loss');
    expect(
      inferMarketReason(
        new Map([
          ['MESH_ERR', 10],
          ['C_CPU', 100],
        ]),
      ),
    ).toBe('container CPU load');
  });

  it('breaks Market family ties deterministically', () => {
    expect(
      inferMarketReason(
        new Map([
          ['C_CPU', 3],
          ['N_CPU', 3],
        ]),
      ),
    ).toBe('container CPU load');
    expect(
      inferMarketReason(
        new Map([
          ['C_WRITE', 3],
          ['C_PROC', 3],
        ]),
      ),
    ).toBe('container process termination');
  });

  it('maps Bank families and falls back to CPU usage', () => {
    expect(inferBankReason(new Map())).toBe('high CPU usage');
    expect(inferBankReason(new Map([['OTHER', 12]]))).toBe('high CPU usage');
    expect(
      inferBankReason(
        new Map([
          ['DISK_R', 2],
          ['CPU', 5],
        ]),
      ),
    ).toBe('high CPU usage');
    expect(inferBankReason(new Map([['NET', 4]]))).toBe('network latency');
    expect(inferBankReason(new Map([['JVM_MEM', 4]]))).toBe('JVM Out of Memory (OOM) Heap');
    expect(
      inferBankReason(
        new Map([
          ['MEM', 3],
          ['JVM_MEM', 3],
        ]),
      ),
    ).toBe('JVM Out of Memory (OOM) Heap');
  });

  it('maps Telecom families and falls back to CPU fault', () => {
    expect(inferTelecomReason(new Map())).toBe('CPU fault');
    expect(inferTelecomReason(new Map([['OTHER', 9]]))).toBe('CPU fault');
    expect(
      inferTelecomReason(
        new Map([
          ['CPU', 2],
          ['NET', 5],
        ]),
      ),
    ).toBe('network loss');
    expect(inferTelecomReason(new Map([['PING', 2]]))).toBe('network delay');
    expect(inferTelecomReason(new Map([['CONN', 2]]))).toBe('db connection limit');
  });
});

describe('familyScoresForCase', () => {
  it('sums within an entity and takes the strongest entity for Market and Bank', () => {
    const strong = makeCase({
      A: [
        makeSeries(12, 19, 'container_cpu_usage_seconds'),
        makeSeries(12, 19, 'container_cpu_load_average_10s'),
        makeSeries(12, 15, 'container_memory_usage_MB'),
      ],
      B: [makeSeries(12, 15, 'container_cpu_usage_seconds')],
    });
    const market = familyScoresForCase('Market', strong);
    const totals = summarizeSeriesTotals(
      strong.entities['A']!,
      BASE,
      BASE + 12 * MIN,
      OPENRCA_ONSET_PROFILES.Market,
    );
    const expectedCpu =
      (totals.get('container_cpu_usage_seconds') ?? 0) +
      (totals.get('container_cpu_load_average_10s') ?? 0);
    const expectedMem = totals.get('container_memory_usage_MB') ?? 0;
    expect(market.get('C_CPU')).toBeCloseTo(expectedCpu, 10);
    expect(market.get('C_MEM')).toBeCloseTo(expectedMem, 10);

    const bankSeries = [
      makeSeries(12, 19, 'OSLinux-CPU_CPU_CPUCpuUtil'),
      makeSeries(12, 15, 'OSLinux-CPU_CPU_UserTime'),
    ];
    const bank = familyScoresForCase('Bank', {
      entities: {
        A: bankSeries,
        B: [
          makeSeries(12, 15, 'OSLinux-CPU_CPU_CPUCpuUtil'),
          makeSeries(12, 15, 'OSLinux-CPU_CPU_CPULoad'),
        ],
      },
      queryStartMs: BASE,
      queryEndMs: BASE + 12 * MIN,
    });
    const aCpu = [
      ...summarizeSeriesTotals(
        bankSeries,
        BASE,
        BASE + 12 * MIN,
        OPENRCA_ONSET_PROFILES.Bank,
      ).values(),
    ].reduce((sum, value) => sum + value, 0);
    expect(bank.get('CPU')).toBeCloseTo(aCpu, 10);
  });

  it('uses the strongest single series for Telecom and handles empty entities', () => {
    const one = makeSeries(12, 15, 'CPU_Used_Pct');
    const two = makeSeries(12, 19, 'CPU_Used_Pct');
    const weak = makeSeries(12, 15, 'foo_cpu');
    const data = makeCase({ A: [two, one, weak] });
    const telecom = familyScoresForCase('Telecom', data);
    const seriesTotals = summarizeSeriesTotals(
      [two, one, weak],
      BASE,
      BASE + 12 * MIN,
      OPENRCA_ONSET_PROFILES.Telecom,
    );
    expect(telecom.get('CPU')).toBeCloseTo(Math.max(...seriesTotals.values()), 10);

    const empty = familyScoresForCase('Market', {
      entities: {},
      queryStartMs: BASE,
      queryEndMs: BASE + MIN,
    });
    expect(empty.size).toBe(0);
  });

  it('infers a reason per system from its own telemetry', () => {
    const market = makeCase({
      A: [makeSeries(12, 15, 'container_cpu_usage_seconds')],
    });
    expect(inferOpenRcaReason('Market', market)).toBe('container CPU load');
    const bank = makeCase({
      A: [makeSeries(12, 15, 'OSLinux-CPU_CPU_CPUCpuUtil')],
    });
    expect(inferOpenRcaReason('Bank', bank)).toBe('high CPU usage');
    const telecom = makeCase({
      A: [makeSeries(12, 15, 'CPU_Used_Pct')],
    });
    expect(inferOpenRcaReason('Telecom', telecom)).toBe('CPU fault');
  });
});

describe('detectOpenRcaTelecomSignal', () => {
  function windowSeries(
    label: string,
    values: readonly number[],
    offsetMinutes = 0,
  ): OpenRcaSeries {
    return {
      label,
      values: [...values],
      timestamps: values.map((_, index) => BASE + (offsetMinutes + index) * MIN),
    };
  }

  function signalCase(entities: Record<string, OpenRcaSeries[]>): OpenRcaCase {
    return makeCase(entities);
  }

  it('detects the earliest database shutdown and ignores filtered series', () => {
    const data = signalCase({
      other: [windowSeries('On_Off_State', [0, 0, 0])],
      db_001: [windowSeries('Other_Label', [1, 1, 1]), windowSeries('On_Off_State', [1, 1, 0], 2)],
      db_002: [windowSeries('On_Off_State', [1, 1, 0], 1)],
      db_003: [windowSeries('On_Off_State', [1, 1, 0], 3)],
    });
    const signal = detectOpenRcaTelecomSignal(data);
    expect(signal).toEqual({
      reason: 'db close',
      component: 'db_002',
      eventTimeMs: BASE + 3 * MIN,
    });
  });

  it('requires a shutdown sample inside the query window', () => {
    const data = signalCase({
      db_001: [windowSeries('On_Off_State', [0, 1, 1], -2)],
    });
    expect(detectOpenRcaTelecomSignal(data)).toBeNull();
    const after = signalCase({
      db_001: [windowSeries('On_Off_State', [1, 1, 0], 12)],
    });
    expect(detectOpenRcaTelecomSignal(after)).toBeNull();
    const healthy = signalCase({
      db_001: [windowSeries('On_Off_State', [1, 1, 1])],
    });
    expect(detectOpenRcaTelecomSignal(healthy)).toBeNull();
  });

  it('detects a multi-sample ICMP outage on the earliest OS node', () => {
    const data = signalCase({
      os_001: [windowSeries('ICMP_ping', [0.1, 1, 1]), windowSeries('ICMP_ping', [1, 0.49, 1], 3)],
      os_002: [windowSeries('ICMP_ping', [1, 0.5, 0.49])],
      os_003: [windowSeries('ICMP_ping', [0.4, 0.2, 1], 2)],
      os_004: [windowSeries('Other_Label', [0, 0, 0])],
      other: [windowSeries('ICMP_ping', [0, 0, 0], 1)],
    });
    expect(detectOpenRcaTelecomSignal(data)).toEqual({
      reason: 'network delay',
      component: 'os_003',
      eventTimeMs: BASE + 2 * MIN,
    });
  });

  it('rejects a single ping outage sample', () => {
    const data = signalCase({
      os_001: [windowSeries('ICMP_ping', [1, 0, 1])],
    });
    expect(detectOpenRcaTelecomSignal(data)).toBeNull();
  });

  it('detects a three-sample login storm above the median', () => {
    const data = signalCase({
      db_001: [windowSeries('Login_Per_Sec', [1, 1, 1, 1, 1, 1, 3, 3, 3, 1, 1, 1, 1])],
    });
    expect(detectOpenRcaTelecomSignal(data)).toEqual({
      reason: 'db connection limit',
      component: 'db_001',
      eventTimeMs: BASE + 6 * MIN,
    });
  });

  it('detects a two-sample strong login storm and skips weak spikes', () => {
    const strong = signalCase({
      db_002: [windowSeries('Login_Per_Sec', [1, 1, 1, 1, 1, 1, 3, 3, 1, 1, 1, 1, 1])],
      db_001: [windowSeries('Login_Per_Sec', [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1])],
    });
    expect(detectOpenRcaTelecomSignal(strong)).toEqual({
      reason: 'db connection limit',
      component: 'db_002',
      eventTimeMs: BASE + 6 * MIN,
    });
    const weak = signalCase({
      db_001: [windowSeries('Login_Per_Sec', [0.5, 0.5, 0.5, 1, 1, 1, 0.5, 0.5])],
    });
    expect(detectOpenRcaTelecomSignal(weak)).toBeNull();
    const zero = signalCase({
      db_001: [windowSeries('Login_Per_Sec', [0, 0, 0, 0, 0, 0, 0, 0])],
    });
    expect(detectOpenRcaTelecomSignal(zero)).toBeNull();
    const ignored = signalCase({
      db_001: [windowSeries('Other_Label', [1, 1, 3, 3, 3, 1])],
      other: [windowSeries('Login_Per_Sec', [1, 1, 3, 3, 3, 1])],
    });
    expect(detectOpenRcaTelecomSignal(ignored)).toBeNull();
  });

  it('scores flat container CPU plateaus and suppresses noisy rises', () => {
    const data = signalCase({
      docker_004: [windowSeries('container_cpu_used', [10, 10, 10, 10, 10, 20, 20, 20, 20])],
      docker_001: [windowSeries('container_cpu_used', [10, 10, 10, 10, 10, 30, 60, 30, 60])],
      docker_002: [windowSeries('container_cpu_used', [10, 10, 10, 10, 10, 40, 40, 40, 40])],
      docker_003: [windowSeries('container_cpu_used', [10, 10, 10, 10, 10, 40, 40, 40, 40])],
      docker_005: [windowSeries('container_cpu_used', [10, 10, 10, 10, 10, 30, 30, 30, 30])],
      docker_006: [windowSeries('Other_Label', [10, 10, 10, 10, 10, 40, 40, 40, 40])],
      other: [windowSeries('container_cpu_used', [10, 10, 10, 10, 10, 90, 90, 90, 90])],
    });
    expect(detectOpenRcaTelecomSignal(data)).toEqual({
      reason: 'CPU fault',
      component: 'docker_002',
      eventTimeMs: BASE + 5 * MIN,
    });
  });

  it('selects the strongest plateau window across a longer series and handles short series', () => {
    const trailing = signalCase({
      other: [windowSeries('container_cpu_used', [10, 10, 10, 10, 10, 40, 40, 40, 40, 40])],
      docker_007: [windowSeries('container_cpu_used', [10, 10, 10, 10, 10, 40, 40, 40, 40, 80])],
    });
    expect(detectOpenRcaTelecomSignal(trailing)).toEqual({
      reason: 'CPU fault',
      component: 'docker_007',
      eventTimeMs: BASE + 5 * MIN,
    });
    const short = signalCase({
      docker_001: [windowSeries('container_cpu_used', [10, 10, 10, 10, 10, 90, 90, 90])],
    });
    expect(detectOpenRcaTelecomSignal(short)).toBeNull();
    const highVariation = signalCase({
      docker_001: [windowSeries('container_cpu_used', [10, 10, 10, 10, 10, 30, 90, 30, 90])],
    });
    const signal = detectOpenRcaTelecomSignal(highVariation);
    expect(signal?.reason).toBe('CPU fault');
  });

  it('orders signatures by specificity', () => {
    const db = windowSeries('On_Off_State', [1, 1, 0], 1);
    const ping = windowSeries('ICMP_ping', [0, 0, 1], 2);
    const login = windowSeries('Login_Per_Sec', [1, 1, 1, 1, 1, 1, 3, 3, 3, 1]);
    const cpu = windowSeries('container_cpu_used', [10, 10, 10, 10, 10, 40, 40, 40, 40], 3);
    const dbEntity = signalCase({ db_001: [db] });
    const pingEntities = { os_001: [ping] };
    const loginEntities = { db_001: [login] };
    const cpuEntities = { docker_001: [cpu] };

    expect(detectOpenRcaTelecomSignal(signalCase({ db_001: [db], os_001: [ping] }))?.reason).toBe(
      'db close',
    );
    expect(
      detectOpenRcaTelecomSignal(signalCase({ os_001: [ping], db_002: [login] }))?.reason,
    ).toBe('network delay');
    expect(
      detectOpenRcaTelecomSignal(signalCase({ db_002: [login], docker_001: [cpu] }))?.reason,
    ).toBe('db connection limit');
    expect(detectOpenRcaTelecomSignal(signalCase(cpuEntities))?.reason).toBe('CPU fault');
    expect(detectOpenRcaTelecomSignal(dbEntity)?.reason).toBe('db close');
    expect(detectOpenRcaTelecomSignal(signalCase({}))).toBeNull();
    expect(detectOpenRcaTelecomSignal(signalCase({ db_001: [db], ...pingEntities }))?.reason).toBe(
      'db close',
    );
    expect(
      detectOpenRcaTelecomSignal(signalCase({ db_001: [login], ...cpuEntities }))?.reason,
    ).toBe('db connection limit');
    expect(
      detectOpenRcaTelecomSignal(signalCase({ ...loginEntities, ...cpuEntities }))?.reason,
    ).toBe('db connection limit');
  });
});

describe('detectOpenRcaBankReasons', () => {
  function windowSeries(
    label: string,
    values: readonly number[],
    offsetMinutes = 0,
  ): OpenRcaSeries {
    return {
      label,
      values: [...values],
      timestamps: values.map((_, index) => BASE + (offsetMinutes + index) * MIN),
    };
  }

  function stepValues(low: number, high: number, length = 15): number[] {
    return Array.from({ length }, (_, index) => (index >= 3 && index <= 10 ? high : low));
  }

  it('exports the tuned Bank signature thresholds and default', () => {
    expect(BANK_CPU_IDLE_MAX).toBe(15);
    expect(BANK_CPU_IDLE_ONSET_RATIO).toBe(0.9);
    expect(BANK_FIN_WAIT_ONSET_MIN).toBe(15);
    expect(BANK_FIN_WAIT_CLUSTER_GAP_MS).toBe(2 * MIN);
    expect(BANK_FIN_WAIT_CLUSTER_SAMPLES).toBe(2);
    expect(BANK_MEMORY_MIN_EVIDENCE).toBe(4);
    expect(BANK_JVM_CPU_LOAD_MIN).toBe(35);
    expect(BANK_JVM_OOM_LOAD_MIN).toBe(10);
    expect(BANK_FIN_WAIT_PACKET_LOSS_MIN).toBe(6);
    expect(BANK_FIN_AMBIENT_BURST_MIN_PEAK).toBe(15);
    expect(BANK_FIN_AMBIENT_BURST_MAX_ONSET_MINUTES).toBe(1);
    expect(BANK_FIN_AMBIENT_BURST_DECAY_RATIO).toBe(0.2);
    expect(BANK_FIN_AMBIENT_BURST_TOTAL_FACTOR).toBe(3);
    expect(OPENRCA_BANK_DEFAULT_REASON).toBe('high disk I/O read usage');
  });

  it('detects a disk-space step and names the strongest entity with name ties', () => {
    const data = makeCase({
      A: [windowSeries('FSUsedSpace', stepValues(10, 500))],
      B: [windowSeries('FSUsedSpace', stepValues(10, 50))],
    });
    expect(detectOpenRcaBankReasons(data)).toEqual([
      { reason: 'high disk space usage', component: 'A', timeMs: BASE + 5 * MIN },
    ]);
    const tie = makeCase({
      Z: [windowSeries('FSUsedSpace', stepValues(10, 500))],
      A: [windowSeries('FSUsedSpace', stepValues(10, 500))],
    });
    expect(detectOpenRcaBankReasons(tie)).toEqual([
      { reason: 'high disk space usage', component: 'A', timeMs: BASE + 5 * MIN },
    ]);
  });

  it('detects a CPU-idle collapse inside the query window only', () => {
    const data = makeCase({
      A: [windowSeries('CPUidleutil', [40, 40, 15.1, 40])],
      B: [
        windowSeries('OSLinux-CPU_CPU_CPUIdleUtil', [40, 40, 15, 40]),
        windowSeries('OSLinux-CPU_CPU_CPUUtil', [40, 40, 40, 40]),
        windowSeries('CPUidleutil', [40], 13),
      ],
      C: [windowSeries('CPUidleutil', [40, 40, 40, 40])],
    });
    expect(detectOpenRcaBankReasons(data)).toEqual([
      { reason: 'high CPU usage', component: 'B', timeMs: BASE + 2 * MIN },
    ]);
    const above = makeCase({
      A: [windowSeries('CPUidleutil', [40, 40, 15.1, 40])],
    });
    expect(detectOpenRcaBankReasons(above)).toEqual([
      { reason: OPENRCA_BANK_DEFAULT_REASON, component: null, timeMs: null },
    ]);
    const outside = makeCase({
      A: [windowSeries('CPUidleutil', [1, 1, 1], -4)],
      B: [windowSeries('CPUidleutil', [1, 1], 13)],
    });
    expect(detectOpenRcaBankReasons(outside)).toEqual([
      { reason: OPENRCA_BANK_DEFAULT_REASON, component: null, timeMs: null },
    ]);
    const tie = makeCase({
      Z: [windowSeries('CPUidleutil', [40, 10, 40])],
      A: [windowSeries('CPUidleutil', [40, 10, 40])],
    });
    expect(detectOpenRcaBankReasons(tie)).toEqual([
      { reason: 'high CPU usage', component: 'A', timeMs: BASE + MIN },
    ]);
    const noOnset = makeCase({
      A: [windowSeries('CPUidleutil', [10, 10])],
    });
    expect(detectOpenRcaBankReasons(noOnset)).toEqual([
      { reason: 'high CPU usage', component: 'A', timeMs: null },
    ]);
    const nonIdle = makeCase({
      A: [windowSeries('OSLinux-CPU_CPU_CPUUtil', [5, 5, 5])],
    });
    expect(detectOpenRcaBankReasons(nonIdle)).toEqual([
      { reason: OPENRCA_BANK_DEFAULT_REASON, component: null, timeMs: null },
    ]);
  });

  it('detects coherent OS memory evidence above the threshold', () => {
    const strong = makeCase({
      A: [
        windowSeries('OSLinux-Memory_MemoryUsed', stepValues(100, 1000)),
        windowSeries('OSLinux-Memory_MemoryFree', stepValues(100, 1000)),
        windowSeries('OSLinux-Memory_MemoryCache', stepValues(100, 1000)),
      ],
      B: [windowSeries('OSLinux-Memory_MemoryUsed', stepValues(100, 50))],
    });
    expect(detectOpenRcaBankReasons(strong)).toEqual([
      { reason: 'high memory usage', component: 'A', timeMs: BASE + 5 * MIN },
    ]);
    const weak = makeCase({
      A: [windowSeries('OSLinux-Memory_MemoryUsed', stepValues(100, 1000))],
    });
    expect(detectOpenRcaBankReasons(weak)).toEqual([
      { reason: OPENRCA_BANK_DEFAULT_REASON, component: null, timeMs: null },
    ]);
  });

  it('detects accumulated TCP FIN-WAIT evidence and picks the strongest entity', () => {
    const data = makeCase({
      B: [windowSeries('OSLinux-NET_TCP-FIN-WAIT', [30, 20])],
      A: [
        windowSeries('TCP-FIN-WAIT', [50, 50]),
        windowSeries('OSLinux-NET_TCP-FIN-WAIT', [10, 10]),
        windowSeries('OSLinux-CPU_CPU_CPUUtil', [40, 40]),
        windowSeries('TCP-FIN-WAIT', [100], 13),
      ],
      C: [windowSeries('TCP-FIN-WAIT', [10, 10])],
    });
    expect(detectOpenRcaBankReasons(data)).toEqual([
      { reason: 'network packet loss', component: 'A', timeMs: BASE },
    ]);
    const tie = makeCase({
      B: [windowSeries('TCP-FIN-WAIT', [50, 50])],
      A: [windowSeries('TCP-FIN-WAIT', [50, 50])],
    });
    expect(detectOpenRcaBankReasons(tie)).toEqual([
      { reason: 'network packet loss', component: 'A', timeMs: BASE },
    ]);
    const below = makeCase({
      A: [windowSeries('TCP-FIN-WAIT', [2, 3])],
    });
    expect(detectOpenRcaBankReasons(below)).toEqual([
      { reason: OPENRCA_BANK_DEFAULT_REASON, component: null, timeMs: null },
    ]);
    const atThreshold = makeCase({
      A: [windowSeries('TCP-FIN-WAIT', [3, 3])],
    });
    expect(detectOpenRcaBankReasons(atThreshold)).toEqual([
      { reason: 'network packet loss', component: 'A', timeMs: null },
    ]);
    const outside = makeCase({
      A: [windowSeries('TCP-FIN-WAIT', [100, 100], 13)],
      B: [windowSeries('TCP-FIN-WAIT', [100, 100], -4)],
    });
    expect(detectOpenRcaBankReasons(outside)).toEqual([
      { reason: OPENRCA_BANK_DEFAULT_REASON, component: null, timeMs: null },
    ]);
  });

  it('derives the packet-loss onset from the first sustained FIN-WAIT cluster', () => {
    const earlyCluster = makeCase({
      A: [
        windowSeries('TCP-FIN-WAIT', [0, 30, 30, 0, 0, 0, 0, 0, 30, 30, 0, 0, 0]),
        windowSeries('OSLinux-NET_TCP-FIN-WAIT', [0, 10, 10, 0, 0, 0, 0, 0, 10, 10, 0, 0, 0]),
      ],
    });
    expect(detectOpenRcaBankReasons(earlyCluster)).toEqual([
      { reason: 'network packet loss', component: 'A', timeMs: BASE + MIN },
    ]);
    const laterCluster = makeCase({
      A: [windowSeries('TCP-FIN-WAIT', [0, 0, 20, 0, 0, 0, 30, 40, 30, 0, 0, 0, 0])],
    });
    expect(detectOpenRcaBankReasons(laterCluster)).toEqual([
      { reason: 'network packet loss', component: 'A', timeMs: BASE + 6 * MIN },
    ]);
    const lowPeak = makeCase({
      A: [windowSeries('TCP-FIN-WAIT', [5, 5, 0, 0, 0, 0, 50, 50, 0, 0, 0, 0, 0])],
    });
    expect(detectOpenRcaBankReasons(lowPeak)).toEqual([
      { reason: 'network packet loss', component: 'A', timeMs: BASE + 6 * MIN },
    ]);
    const isolated = makeCase({
      A: [windowSeries('TCP-FIN-WAIT', [30, 0, 0, 30, 0, 0, 30, 0, 0, 30, 0, 0, 30])],
    });
    expect(detectOpenRcaBankReasons(isolated)).toEqual([
      { reason: 'network packet loss', component: 'A', timeMs: null },
    ]);
  });

  it('does not emit a packet-loss signature for an ambient window-open FIN burst', () => {
    // A startup/reconnect burst spikes once at the window open and decays immediately; it is
    // not the sustained half-closed-socket accumulation a real packet-loss fault produces.
    // The engine must fall through to the residual reason so ranking can name the true component.
    const ambient = makeCase({
      IG01: [windowSeries('TCP-FIN-WAIT', [42, 4, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0])],
    });
    const [signal] = detectOpenRcaBankReasons(ambient);
    // The ambient burst must not become a packet-loss signature that hijacks IG01 as the cause.
    expect(signal!.reason).not.toBe('network packet loss');
    expect(signal!.component).toBeNull();
  });

  it('keeps packet loss when a weaker ambient burst coexists with a stronger sustained accumulation', () => {
    // The guard must inspect only the entity the FIN signature would name (the strongest by
    // subtotal). A weaker startup burst on another entity must not mask a real packet-loss fault.
    const data = makeCase({
      IG01: [windowSeries('TCP-FIN-WAIT', [42, 4, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0])],
      MG02: [windowSeries('TCP-FIN-WAIT', [0, 20, 20, 20, 20, 20, 0, 0, 0, 0, 0, 0, 0])],
    });
    expect(detectOpenRcaBankReasons(data)).toEqual([
      { reason: 'network packet loss', component: 'MG02', timeMs: BASE + MIN },
    ]);
  });

  it('keeps a sustained FIN accumulation as packet loss even when it starts at the window open', () => {
    // The guard must not suppress a genuine packet-loss fault whose peak sits at the first bucket:
    // sustained, non-decaying evidence is the signature of accumulated half-closed sockets.
    const sustained = makeCase({
      A: [windowSeries('TCP-FIN-WAIT', [60, 50, 40, 30, 0, 0, 0, 0, 0, 0, 0, 0, 0])],
    });
    expect(detectOpenRcaBankReasons(sustained)).toEqual([
      { reason: 'network packet loss', component: 'A', timeMs: BASE },
    ]);
  });

  it('orders simultaneous signatures by specificity', () => {
    const data = makeCase({
      disk: [windowSeries('FSUsedSpace', stepValues(10, 500))],
      cpu: [windowSeries('CPUidleutil', [40, 40, 10, 40])],
      mem: [
        windowSeries('OSLinux-Memory_MemoryUsed', stepValues(100, 1000)),
        windowSeries('OSLinux-Memory_MemoryFree', stepValues(100, 1000)),
        windowSeries('OSLinux-Memory_MemoryCache', stepValues(100, 1000)),
      ],
      net: [windowSeries('TCP-FIN-WAIT', [60, 50])],
    });
    expect(detectOpenRcaBankReasons(data)).toEqual([
      { reason: 'high disk space usage', component: 'disk', timeMs: BASE + 5 * MIN },
      { reason: 'high CPU usage', component: 'cpu', timeMs: BASE + 2 * MIN },
      { reason: 'high memory usage', component: 'mem', timeMs: BASE + 5 * MIN },
      { reason: 'network packet loss', component: 'net', timeMs: BASE },
    ]);
  });

  it('detects JVM CPU saturation and OOM GC-thrash plateaus with their onsets', () => {
    const cpu = makeCase({
      A: [windowSeries('JVM-Operating System_7779_JVM_JVM_CPULoad', [0.2, 0.2, 30, 50, 50, 0.2])],
    });
    expect(detectOpenRcaBankReasons(cpu)).toEqual([
      { reason: 'high JVM CPU load', component: 'A', timeMs: BASE + 2 * MIN },
    ]);
    const boundaryCpu = makeCase({
      A: [windowSeries('JVM-Operating System_7779_JVM_JVM_CPULoad', [0.2, 35, 35, 0.2])],
    });
    expect(detectOpenRcaBankReasons(boundaryCpu)).toEqual([
      { reason: 'high JVM CPU load', component: 'A', timeMs: BASE + MIN },
    ]);
    const oom = makeCase({
      A: [windowSeries('JVM-Operating System_7779_JVM_JVM_CPULoad', [0.2, 14.9, 25.8, 25.8, 0.2])],
    });
    expect(detectOpenRcaBankReasons(oom)).toEqual([
      { reason: 'JVM Out of Memory (OOM) Heap', component: 'A', timeMs: BASE + MIN },
    ]);
    const boundaryOom = makeCase({
      A: [windowSeries('JVM-Operating System_7779_JVM_JVM_CPULoad', [0.2, 34.9, 34.9, 0.2])],
    });
    expect(detectOpenRcaBankReasons(boundaryOom)).toEqual([
      { reason: 'JVM Out of Memory (OOM) Heap', component: 'A', timeMs: BASE + MIN },
    ]);
    const below = makeCase({
      A: [windowSeries('JVM-Operating System_7779_JVM_JVM_CPULoad', [0.2, 9.9, 9.9, 0.2])],
    });
    expect(detectOpenRcaBankReasons(below)).toEqual([
      { reason: OPENRCA_BANK_DEFAULT_REASON, component: null, timeMs: null },
    ]);
    const tie = makeCase({
      Z: [windowSeries('JVM-Operating System_7779_JVM_JVM_CPULoad', [0.2, 50, 50, 0.2])],
      A: [windowSeries('JVM-Operating System_7779_JVM_JVM_CPULoad', [0.2, 50, 50, 0.2])],
    });
    expect(detectOpenRcaBankReasons(tie)).toEqual([
      { reason: 'high JVM CPU load', component: 'A', timeMs: BASE + MIN },
    ]);
    const outside = makeCase({
      A: [windowSeries('JVM-Operating System_7779_JVM_JVM_CPULoad', [0.2, 50, 50], 13)],
    });
    expect(detectOpenRcaBankReasons(outside)).toEqual([
      { reason: OPENRCA_BANK_DEFAULT_REASON, component: null, timeMs: null },
    ]);
    const weaker = makeCase({
      A: [windowSeries('JVM-Operating System_7779_JVM_JVM_CPULoad', [0.2, 50, 50, 0.2])],
      B: [windowSeries('JVM-Operating System_7779_JVM_JVM_CPULoad', [0.2, 25, 25, 0.2])],
    });
    expect(detectOpenRcaBankReasons(weaker)).toEqual([
      { reason: 'high JVM CPU load', component: 'A', timeMs: BASE + MIN },
    ]);
  });

  it('exposes the residual signal independently of detected signatures', () => {
    const disk = makeCase({ A: [windowSeries('FSUsedSpace', stepValues(10, 500))] });
    expect(detectOpenRcaBankReasons(disk)).toEqual([
      { reason: 'high disk space usage', component: 'A', timeMs: BASE + 5 * MIN },
    ]);
    expect(detectOpenRcaBankResidualSignal(disk)).toEqual({
      reason: OPENRCA_BANK_DEFAULT_REASON,
      component: null,
      timeMs: null,
    });
    const net = makeCase({
      A: [windowSeries('OSLinux-NET_Network', stepValues(10, 500))],
    });
    expect(detectOpenRcaBankResidualSignal(net)).toEqual({
      reason: 'network latency',
      component: null,
      timeMs: null,
    });
  });

  it('falls back to residual families and then to the default reason', () => {
    expect(
      detectOpenRcaBankReasons({
        entities: { A: [windowSeries('OSLinux-NET_Network', stepValues(10, 500))] },
        queryStartMs: BASE,
        queryEndMs: BASE + 12 * MIN,
      }),
    ).toEqual([{ reason: 'network latency', component: null, timeMs: null }]);
    expect(
      detectOpenRcaBankReasons({
        entities: { A: [windowSeries('jvm_heapmemoryused', stepValues(10, 500))] },
        queryStartMs: BASE,
        queryEndMs: BASE + 12 * MIN,
      }),
    ).toEqual([{ reason: 'JVM Out of Memory (OOM) Heap', component: null, timeMs: null }]);
    expect(
      detectOpenRcaBankReasons({
        entities: { A: [windowSeries('dskread', stepValues(10, 500))] },
        queryStartMs: BASE,
        queryEndMs: BASE + 12 * MIN,
      }),
    ).toEqual([{ reason: 'high disk I/O read usage', component: null, timeMs: null }]);
    expect(
      detectOpenRcaBankReasons({
        entities: {
          A: [
            windowSeries('OSLinux-NET_Network', stepValues(10, 500)),
            windowSeries('jvm_heapmemoryused', stepValues(10, 500)),
          ],
        },
        queryStartMs: BASE,
        queryEndMs: BASE + 12 * MIN,
      }),
    ).toEqual([{ reason: 'JVM Out of Memory (OOM) Heap', component: null, timeMs: null }]);
    expect(
      detectOpenRcaBankReasons({
        entities: { A: [windowSeries('OSLinux-CPU_CPU_CPUCpuUtil', stepValues(10, 500))] },
        queryStartMs: BASE,
        queryEndMs: BASE + 12 * MIN,
      }),
    ).toEqual([{ reason: OPENRCA_BANK_DEFAULT_REASON, component: null, timeMs: null }]);
    expect(
      detectOpenRcaBankReasons({
        entities: { A: [windowSeries('Mysql-MySQL_3306_Com_commit', stepValues(10, 500))] },
        queryStartMs: BASE,
        queryEndMs: BASE + 12 * MIN,
      }),
    ).toEqual([{ reason: OPENRCA_BANK_DEFAULT_REASON, component: null, timeMs: null }]);
  });
});
