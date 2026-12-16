import { describe, expect, it } from 'vitest';
import { isDeterministicDbFault, isTransientDbFault } from '../../src/shared/pg-fault';
import { isDeterministicPublishFault } from '../../src/sync/publisher';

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

