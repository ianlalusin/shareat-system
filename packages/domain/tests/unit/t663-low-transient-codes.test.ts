import { describe, expect, it } from 'vitest';
import { isDeterministicDbFault, isTransientDbFault } from '../../src/shared/pg-fault';
import { isDeterministicPublishFault, isTransientPublishFault } from '../../src/sync/publisher';
import { INTERNAL_FINAL_SENTENCE, quarantineSentence } from '../../src/sync/health';
import { INTERNAL_FINAL_MARK } from '../../src/sync/ingestor';
import { errorFields } from '@shareat/core/logger';

const coded = (code: string) => Object.assign(new Error('x'), { code });
const wrapped = (code: string) => Object.assign(new Error('Failed query'), { cause: coded(code) });

/** T-663 LOW - postgres.js connection codes pass; 40002 / 08P01 do not; retry says the real reason. MUTANT: the old class-only test. */
describe('pg-fault classification', () => {
  it('CONNECTION_CLOSED / ECONNRESET / ECONNREFUSED are transient (also wrapped by drizzle)', () => {
    for (const c of ['CONNECTION_CLOSED', 'ECONNRESET', 'ECONNREFUSED']) {
      expect(isTransientDbFault(coded(c))).toBe(true);
      expect(isTransientDbFault(wrapped(c))).toBe(true);
    }
  });
  it('40002 and 08P01 are deterministic even though their class is retryable; 40001 and 08006 still pass', () => {
    expect(isTransientDbFault(wrapped('40002'))).toBe(false);
    expect(isTransientDbFault(wrapped('08P01'))).toBe(false);
    expect(isDeterministicDbFault(wrapped('40002'))).toBe(true);
    expect(isTransientDbFault(wrapped('40001'))).toBe(true);
    expect(isTransientDbFault(wrapped('08006'))).toBe(true);
    expect(isTransientDbFault(wrapped('23505'))).toBe(false);
  });
});

/** T-663 S-01 rest - "no config" and deterministic faults are final (retryable: false). */
describe('publisher: deterministic faults', () => {
  it('not configured and a constraint violation are final; a connection drop is not', () => {
    expect(isDeterministicPublishFault(new Error('No Firebase service account configured. Set FIREBASE_SERVICE_ACCOUNT_KEY_FILE'))).toBe(true);
    expect(isDeterministicPublishFault(wrapped('23505'))).toBe(true);
    expect(isDeterministicPublishFault(wrapped('08006'))).toBe(false);
    expect(isDeterministicPublishFault(new Error('socket hang up'))).toBe(false);
  });
});


/** T-663 C1 - a temporary publish fault never counts toward the cap. MUTANT: everything not deterministic counted. */
describe('publisher: temporary faults', () => {
  it('network, gRPC status and token-fetch faults are transient; a bug is not', () => {
    for (const e of [new Error('socket hang up'), Object.assign(new Error('x'), { code: 14 }), new Error('4 DEADLINE_EXCEEDED: deadline'), new Error('Error fetching access token: getaddrinfo ENOTFOUND oauth2.googleapis.com'), Object.assign(new Error('x'), { code: 'RESOURCE_EXHAUSTED' }), wrapped('08006')]) {
      expect(isTransientPublishFault(e), String(e)).toBe(true);
    }
    expect(isTransientPublishFault(new Error('Cannot read properties of undefined'))).toBe(false);
    expect(isTransientPublishFault(wrapped('23505'))).toBe(false);
  });
});

/** T-663 C3 - an internal_error that Retry cannot cure says so, without the marker showing. */
describe('quarantine sentence for a final internal_error', () => {
  const row = (reasonCode: string, reasonDetail: string | null) => ({ reasonCode, reasonDetail }) as never;
  it('has its own sentence, the real reason, and no marker', () => {
    const text = quarantineSentence(row('internal_error', `${INTERNAL_FINAL_MARK}[22P02] invalid input syntax for type uuid`));
    expect(text).toContain(INTERNAL_FINAL_SENTENCE);
    expect(text).toContain('[22P02] invalid input syntax for type uuid');
    expect(text).not.toContain(INTERNAL_FINAL_MARK.trim());
  });
  it('an ordinary internal_error keeps the Retry sentence', () => {
    expect(quarantineSentence(row('internal_error', 'boom'))).toMatch(/Retry; if it sticks/);
  });
  it('unknown_credential leads with an accurate sentence', () => {
    expect(quarantineSentence(row('unknown_credential', null))).not.toMatch(/No open employment/);
  });
});

describe('errorFields', () => {
  it('never carries the query text or its parameters, keeps name, deepest message and SQLSTATE', () => {
    const driverErr = Object.assign(new Error('invalid input syntax for type uuid: "x"'), { code: '22P02' });
    const drizzle = Object.assign(new Error('Failed query: insert into t values ($1)\nparams: secret-value'), { cause: driverErr });
    const f = errorFields(drizzle);
    expect(JSON.stringify(f)).not.toMatch(/secret-value|Failed query/);
    expect(f).toMatchObject({ errName: 'Error', sqlState: '22P02' });
  });
});
