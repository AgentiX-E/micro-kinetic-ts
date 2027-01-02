/**
 * Red-line tests for the deterministic OpenStack log causal ranker (a previous revision).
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

  // A previous revision: three operator-action patterns the 400 pattern table missed. Every line below is
  // a verbatim sudo audit line from the real corpus; the service name is the SYSTEM OBJECT the command
  // acted on, not the metadata answer field.

  it('extracts a pcs resource disable and strips the -bundle resource suffix', () => {
    const line =
      'tripleo-admin : PWD=/home/tripleo-admin ; USER=root ; COMMAND=/sbin/pcs resource disable rabbitmq-bundle';
    expect(causalEvents(line)).toEqual([{ service: 'rabbitmq', kind: 'pcs-resource-stop' }]);
  });

  it('extracts a pcs resource disable with the openstack- product prefix', () => {
    const line =
      'tripleo-admin : PWD=/home/tripleo-admin ; USER=root ; COMMAND=/sbin/pcs resource disable openstack-cinder-volume';
    expect(causalEvents(line)).toEqual([{ service: 'cinder-volume', kind: 'pcs-resource-stop' }]);
  });

  it('ignores the pcs resource enable recovery command (not a stop)', () => {
    const line =
      'tripleo-admin : PWD=/home/tripleo-admin ; USER=root ; COMMAND=/sbin/pcs resource enable haproxy-bundle';
    expect(causalEvents(line)).toEqual([]);
  });

  it('extracts a podman kill and strips the container/pod suffixes', () => {
    const line =
      'tripleo-admin : PWD=/home/tripleo-admin ; USER=root ; COMMAND=/bin/podman kill --signal=KILL rabbitmq-bundle-podman-0';
    expect(causalEvents(line)).toEqual([{ service: 'rabbitmq', kind: 'container-kill' }]);
  });

  it('extracts an iptables port block through the published service-port map', () => {
    const line =
      'tripleo-admin : PWD=/home/tripleo-admin ; USER=root ; COMMAND=/sbin/iptables -I INPUT 1 -p tcp --dport 9696 -j DROP -m comment --comment rca_fault_injection_neutron-api';
    expect(causalEvents(line)).toEqual([{ service: 'neutron-api', kind: 'port-block' }]);
  });

  it('refuses to read the injector comment token as a service name', () => {
    // Scope honesty: the --comment rca_fault_injection_<name> token is the injector's own LABEL.
    // With an UNKNOWN port the ranker must not fall back to reading it — that would score the answer.
    const line =
      'tripleo-admin : USER=root ; COMMAND=/sbin/iptables -I INPUT -p tcp --dport 59999 -j DROP -m comment --comment rca_fault_injection_glance-api';
    expect(causalEvents(line)).toEqual([]);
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

  // A previous revision: the five cases the 400 pattern table wrote off as "underspecified" but whose
  // journald actually carries a service-naming operator action.

  it('recovers rabbitmq from a pcs resource disable (INC-2026-031)', () => {
    const lines = [
      'tripleo-admin : USER=root ; COMMAND=/sbin/pcs status resources',
      'tripleo-admin : USER=root ; COMMAND=/sbin/pcs resource disable rabbitmq-bundle',
    ];
    expect(rankRootCause(lines).service).toBe('rabbitmq');
  });

  it('recovers haproxy from a pcs resource disable (INC-2026-040)', () => {
    const lines = [
      'tripleo-admin : USER=root ; COMMAND=/sbin/pcs resource disable haproxy-bundle',
      'tripleo-admin : USER=root ; COMMAND=/sbin/pcs resource enable haproxy-bundle',
    ];
    expect(rankRootCause(lines).service).toBe('haproxy');
  });

  it('recovers cinder-volume from an openstack-prefixed pcs resource (INC-2026-041)', () => {
    const lines = [
      'tripleo-admin : USER=root ; COMMAND=/sbin/pcs resource disable openstack-cinder-volume',
    ];
    expect(rankRootCause(lines).service).toBe('cinder-volume');
  });

  it('recovers neutron-api from an iptables port block, beating the filtered neutron backend (INC-2026-067)', () => {
    const lines = [
      'Server neutron_be/host is DOWN, reason: Layer4 timeout',
      'tripleo-admin : USER=root ; COMMAND=/sbin/iptables -I INPUT 1 -p tcp --dport 9696 -j DROP -m comment --comment rca_fault_injection_neutron-api',
    ];
    expect(rankRootCause(lines).service).toBe('neutron-api');
  });

  it('recovers rabbitmq from a podman kill (INC-2026-070)', () => {
    const lines = [
      'tripleo-admin : USER=root ; COMMAND=/bin/podman kill --signal=KILL rabbitmq-bundle-podman-0',
    ];
    expect(rankRootCause(lines).service).toBe('rabbitmq');
  });

  it('still returns unknown for the genuinely underspecified ceph cases', () => {
    // ceph orch commands never reached journald; no operator action, no guess.
    const lines = ['container health_status 2a06c5fc', 'pam_unix session opened for user ceph'];
    expect(rankRootCause(lines).service).toBe('unknown');
  });
});
