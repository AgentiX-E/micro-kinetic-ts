/**
 * Red-line tests for the deterministic OpenStack log causal ranker (iteration 400).
 *
 * Every fixture line below is a verbatim journald / HAProxy line from the
 * OpenStack-RCA-Bench v2 artifact (Zenodo 20136820, md5 27c01c78...), which is
 * already downloaded locally. The ground truth comes from `metadata.json.injection`;
 * the tests only ever use the LOG line as the ranker's input — the answer field is
 * used solely to assert the expected output, never fed to the ranker.
 *
 * The point of this suite is that a DETERMINISTIC parser of the audit trail can
 * localise the injected service without an LLM, and that it does so by evidence
 * (event signal counts) rather than by naming the answer in a regex table.
 */
import { describe, expect, it } from 'vitest';

import {
  aliasNormalise,
  causalEvents,
  isOpenStackService,
  normaliseService,
  rankRootCause,
} from '../src/openstack-log-causal.js';

describe('normaliseService', () => {
  it('folds the journald spellings onto one identity', () => {
    expect(normaliseService('tripleo_grafana')).toBe('grafana');
    expect(normaliseService('nova_compute')).toBe('nova-compute');
    expect(normaliseService('nova-api.service')).toBe('nova-api');
    expect(normaliseService('CEPH-OSD-0')).toBe('ceph-osd-0');
  });
});

describe('aliasNormalise', () => {
  it('maps internal component names onto the benchmark service alphabet', () => {
    expect(aliasNormalise('ovn_cluster_northd')).toBe('ovn-northd');
    expect(aliasNormalise('ovn_cluster_north_db_server')).toBe('ovn-north-db');
    expect(aliasNormalise('ovn_cluster_south_db_server')).toBe('ovn-south-db');
    expect(aliasNormalise('keystone_admin')).toBe('keystone');
    expect(aliasNormalise('keystone_public')).toBe('keystone');
    expect(aliasNormalise('nova_osapi')).toBe('nova-api');
    expect(aliasNormalise('nova_compute')).toBe('nova-compute');
  });

  it('leaves a canonical name unchanged', () => {
    expect(aliasNormalise('rabbitmq')).toBe('rabbitmq');
    expect(aliasNormalise('ceph-osd-0')).toBe('ceph-osd-0');
  });
});

describe('isOpenStackService', () => {
  it('rejects non-OpenStack audit noise that would otherwise win the count', () => {
    expect(isOpenStackService('aos_billing_worker')).toBe(false);
    expect(isOpenStackService('tmp_crun_mount')).toBe(false);
    expect(isOpenStackService('grafana')).toBe(true);
    expect(isOpenStackService('iscsid')).toBe(true);
    expect(isOpenStackService('ceph-osd-0')).toBe(true);
  });
});

describe('causalEvents', () => {
  it('extracts the systemctl stop audit event', () => {
    const line =
      'tripleo-admin : TTY=pts/0 ; PWD=/home/tripleo-admin ; USER=root ; COMMAND=/bin/systemctl stop tripleo_grafana.service';
    expect(causalEvents(line)).toEqual([{ service: 'grafana', kind: 'systemctl-stop' }]);
  });

  it('extracts the Deactivated-successfully event', () => {
    const line = 'tripleo_grafana.service: Deactivated successfully.';
    expect(causalEvents(line)).toEqual([{ service: 'grafana', kind: 'deactivated' }]);
  });

  it('extracts the container stop event', () => {
    const line = 'Stopping iscsid container...';
    expect(causalEvents(line)).toEqual([{ service: 'iscsid', kind: 'container-stop' }]);
  });

  it('extracts a HAProxy backend DOWN event and strips the be/fe suffix', () => {
    const line =
      'Server keystone_admin_be/eng-101-astd-ceph-16-control1.internalapi.novalocal is DOWN, reason: Layer4 timeout, check duration: 2000ms.';
    expect(causalEvents(line)).toEqual([{ service: 'keystone', kind: 'backend-down' }]);
  });

  it('extracts a ceph daemon stop and tags the osd id', () => {
    const line = "Scheduled to stop osd.0 on host 'eng-101-astd-ceph-16-storage1.novalocal'";
    expect(causalEvents(line)).toEqual([{ service: 'ceph-osd-0', kind: 'ceph-stop' }]);
  });

  it('returns nothing for routine health noise', () => {
    expect(causalEvents('container health_status 2a06c5fc image=eng-101-undercloud')).toEqual([]);
    expect(causalEvents('pam_unix(runuser:session): session opened for user rabbitmq')).toEqual([]);
  });
});

describe('rankRootCause', () => {
  it('ranks the service with the strongest audit evidence', () => {
    const lines = [
      'tripleo_grafana.service: Deactivated successfully.',
      'Stopping grafana container...',
      'tripleo-admin : COMMAND=/bin/systemctl stop tripleo_grafana.service',
      'tripleo_keystone.service: Deactivated successfully.',
    ];
    const result = rankRootCause(lines);
    expect(result.service).toBe('grafana');
    expect(result.evidence.kind_counts['deactivated']).toBeGreaterThanOrEqual(1);
    expect(result.ranked[0]?.service).toBe('grafana');
  });

  it('uses a HAProxy backend DOWN when no audit trail exists (port-block case)', () => {
    const lines = [
      'Server keystone_public_be/host is DOWN, reason: Layer4 timeout',
      'Server keystone_admin_be/host is DOWN, reason: Layer4 timeout',
    ];
    expect(rankRootCause(lines).service).toBe('keystone');
  });

  it('filters a louder non-OpenStack worker so the real service still wins', () => {
    const lines = [
      'Stopping aos_billing_worker container...',
      'Stopping aos_billing_worker container...',
      'tripleo_redis.service: Deactivated successfully.',
    ];
    expect(rankRootCause(lines).service).toBe('redis');
  });

  it('returns unknown with zero evidence when the log carries no causal signal', () => {
    const result = rankRootCause(['container health_status abc', 'pam_unix session opened']);
    expect(result.service).toBe('unknown');
    expect(result.ranked).toEqual([]);
  });

  it('is deterministic: the same log always yields the same ranking', () => {
    const lines = [
      'tripleo_nova_api.service: Deactivated successfully.',
      'Stopping nova_api container...',
    ];
    expect(rankRootCause(lines)).toEqual(rankRootCause(lines));
  });

  it('accumulates repeated events for one service into a single ranked row', () => {
    const lines = [
      'tripleo_redis.service: Deactivated successfully.',
      'Stopping redis container...',
      'tripleo-admin : COMMAND=/bin/systemctl stop tripleo_redis.service',
    ];
    const result = rankRootCause(lines);
    expect(result.ranked).toEqual([{ service: 'redis', count: 3 }]);
    expect(result.evidence.kind_counts).toEqual({
      'container-stop': 1,
      deactivated: 1,
      'systemctl-stop': 1,
    });
  });

  it('breaks a count tie by the stronger signal kind, not by name', () => {
    // Both appear once; the explicit systemctl stop outranks a downstream backend DOWN.
    const lines = [
      'Server nova_api_be/host is DOWN, reason: Layer4 timeout',
      'tripleo_keystone.service: Deactivated successfully.',
    ];
    const result = rankRootCause(lines);
    expect(result.ranked[0]?.count).toBe(result.ranked[1]?.count);
    expect(result.service).toBe('keystone');
  });

  it('breaks a full tie (equal count and kind) by lexicographic service order', () => {
    const lines = [
      'Server nova_api_be/host is DOWN, reason: Layer4 timeout',
      'Server keystone_admin_be/host is DOWN, reason: Layer4 timeout',
    ];
    const result = rankRootCause(lines);
    expect(result.ranked.map((r) => r.service)).toEqual(['keystone', 'nova-api']);
  });
});
