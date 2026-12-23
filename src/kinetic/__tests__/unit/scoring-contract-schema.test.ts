/**
 * The scoring contract's versioned schema and canonical digest.
 *
 * The contract is data, so its parser is the only place a malformed probe can be refused by name before the
 * engine runs. Every rejection names the field path; every default (`acute`, all four invariants) is materialised
 * in the parsed value so downstream measurement cannot disagree about what was requested.
 *
 * @module __tests__/unit/scoring-contract-schema
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { KineticError } from '../../../core/index.js';
import { canonicalJson, sha256Hex } from '../../scoring-contract/digest.js';
import {
  parseScoringContract,
  SCORING_CONTRACT_SCHEMA_VERSION,
  SCORING_INVARIANTS,
  ScoringContractError,
} from '../../scoring-contract/schema.js';

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));

/** A minimal valid document; each test mutates one field. */
function validDocument(): Record<string, unknown> {
  return {
    schemaVersion: SCORING_CONTRACT_SCHEMA_VERSION,
    tolerance: { scoreAbs: 1e-9 },
    probes: [
      {
        id: 'probe-one',
        description: 'a valid probe',
        topK: 2,
        input: { graph: { nodes: [] }, metrics: {} },
        expected: { order: ['svc'], invariants: ['finite'] },
      },
    ],
  };
}

/** Apply a mutation to a fresh valid document and expect a typed contract error naming `path`. */
function refuses(mutate: (document: Record<string, any>) => void, path: string): void {
  const document = validDocument();
  mutate(document);
  let thrown: unknown;
  try {
    parseScoringContract(document);
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(ScoringContractError);
  expect(thrown).toBeInstanceOf(KineticError);
  expect((thrown as ScoringContractError).errorCode).toBe('SCORING_CONTRACT_ERROR');
  expect((thrown as Error).message).toContain(path);
}

describe('canonicalJson and sha256Hex', () => {
  it('sorts object keys recursively, keeps array order and drops undefined members', () => {
    expect(canonicalJson({ b: 1, a: { d: [3, 2], c: null } })).toBe(
      '{"a":{"c":null,"d":[3,2]},"b":1}',
    );
    expect(canonicalJson({ keep: 1, drop: undefined })).toBe('{"keep":1}');
    expect(canonicalJson([{ z: true, a: false }, 'text'])).toBe('[{"a":false,"z":true},"text"]');
    expect(canonicalJson(undefined)).toBe('null');
    expect(canonicalJson(42)).toBe('42');
  });

  it('hashes UTF-8 text with SHA-256 in lower-case hex', () => {
    expect(sha256Hex('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });
});

describe('parseScoringContract', () => {
  it('parses the shipped v1 fixture', () => {
    const fixture = JSON.parse(
      readFileSync(join(ROOT, 'fixtures', 'scoring-contract.v1.json'), 'utf8'),
    );
    const contract = parseScoringContract(fixture);
    expect(contract.schemaVersion).toBe('scoring-contract/v1');
    expect(contract.tolerance.scoreAbs).toBe(1e-9);
    expect(contract.probes.map((probe) => probe.id)).toEqual([
      'public-regression-acute',
      'diamond-fan-in',
      'flat-series-no-anomaly',
    ]);
  });

  it('materialises the defaults: acute scenario, all four invariants, no pinned scores', () => {
    const document = validDocument();
    const probe = (document['probes'] as Record<string, unknown>[])[0]!;
    delete probe['scenario'];
    delete (probe['expected'] as Record<string, unknown>)['invariants'];
    const parsed = parseScoringContract(document);
    expect(parsed.probes[0]!.scenario).toBe('acute');
    expect(parsed.probes[0]!.expected.invariants).toEqual([...SCORING_INVARIANTS]);
    expect('scores' in parsed.probes[0]!.expected).toBe(false);
  });

  it('keeps pinned scores when present', () => {
    const document = validDocument();
    (document['probes'] as Record<string, any>[])[0]!.expected.scores = { svc: 0.5 };
    const parsed = parseScoringContract(document);
    expect(parsed.probes[0]!.expected.scores).toEqual({ svc: 0.5 });
  });

  it('refuses a document that is not an object', () => {
    for (const value of [null, [], 'contract', 3]) {
      expect(() => parseScoringContract(value)).toThrow(/document must be an object/);
    }
  });

  it('refuses an unknown or missing schema version', () => {
    refuses((document) => {
      document['schemaVersion'] = 'scoring-contract/v0';
    }, 'schemaVersion');
  });

  it('refuses a missing tolerance or a score tolerance that is not finite and non-negative', () => {
    refuses((document) => {
      document['tolerance'] = null;
    }, 'tolerance');
    refuses((document) => {
      document['tolerance'].scoreAbs = -1;
    }, 'tolerance.scoreAbs');
    refuses((document) => {
      document['tolerance'].scoreAbs = Number.NaN;
    }, 'tolerance.scoreAbs');
    refuses((document) => {
      document['tolerance'].scoreAbs = '1e-9';
    }, 'tolerance.scoreAbs');
  });

  it('refuses a missing, non-array or empty probes list', () => {
    refuses((document) => {
      delete document['probes'];
    }, 'probes');
    refuses((document) => {
      document['probes'] = [];
    }, 'probes');
  });

  it('refuses a malformed probe record', () => {
    refuses((document) => {
      document['probes'] = ['probe'];
    }, 'probes[0]');
    refuses((document) => {
      document['probes'][0].id = '';
    }, 'probes[0].id');
    refuses((document) => {
      document['probes'][0].description = '   ';
    }, 'probes[0].description');
    refuses((document) => {
      document['probes'][0].scenario = 'weekly';
    }, 'probes[0].scenario');
  });

  it('refuses duplicate probe ids', () => {
    refuses((document) => {
      const probe = document['probes'][0];
      document['probes'].push({ ...probe });
    }, "probes[1].id must be unique (duplicate 'probe-one')");
  });

  it('refuses an out-of-domain topK', () => {
    for (const topK of [0, 1.5, Number.NaN, '2']) {
      refuses((document) => {
        document['probes'][0].topK = topK;
      }, 'probes[0].topK');
    }
  });

  it('refuses an input without both documents', () => {
    refuses((document) => {
      document['probes'][0].input = null;
    }, 'probes[0].input');
    refuses((document) => {
      delete document['probes'][0].input.graph;
    }, 'probes[0].input');
    refuses((document) => {
      delete document['probes'][0].input.metrics;
    }, 'probes[0].input');
  });

  it('refuses malformed expected order, scores and invariants', () => {
    refuses((document) => {
      document['probes'][0].expected = null;
    }, 'probes[0].expected');
    refuses((document) => {
      document['probes'][0].expected.order = 'svc';
    }, 'probes[0].expected.order');
    refuses((document) => {
      document['probes'][0].expected.order = [''];
    }, 'probes[0].expected.order[0]');
    refuses((document) => {
      document['probes'][0].expected.scores = [];
    }, 'probes[0].expected.scores');
    refuses((document) => {
      document['probes'][0].expected.scores = { svc: Number.NaN };
    }, 'probes[0].expected.scores.svc');
    refuses((document) => {
      document['probes'][0].expected.invariants = 'finite';
    }, 'probes[0].expected.invariants');
    refuses((document) => {
      document['probes'][0].expected.invariants = [];
    }, 'probes[0].expected.invariants');
    refuses((document) => {
      document['probes'][0].expected.invariants = ['monotone'];
    }, 'probes[0].expected.invariants[0]');
  });
});
