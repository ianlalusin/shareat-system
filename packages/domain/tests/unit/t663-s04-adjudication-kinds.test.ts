import { afterEach, describe, expect, it, vi } from 'vitest';
import { logger } from '@shareat/core/logger';
import { FrozenDayError, AdjudicationError } from '../../src/attendance/adjudicate';
import { describeAdjudicationFailure } from '../../src/sync/ingestor';
import { adjudicationRunFailures } from '../../src/scheduler';

/**
 * T-663 S-04 - a saved punch whose day recompute failed: a frozen-day refusal stays quiet; any other exception is logged and becomes a failure of the run (lane health).
 * MUTANTS (each goes red): every failure treated as frozen (no log, no run failure); every failure logged/raised (frozen day pages someone).
 */
afterEach(() => vi.restoreAllMocks());
const ORG = { id: 'o1', name: 'Org' };

describe('describeAdjudicationFailure', () => {
  it('a frozen-day refusal is quiet: no log line', () => {
    const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    const r = describeAdjudicationFailure(new FrozenDayError('Attendance day d1 is frozen by pay run p1.'), 'c1');
    expect(r.kind).toBe('frozen');
    expect(error).not.toHaveBeenCalled();
  });
  it('any other exception (a deadlock, a bug, a plain AdjudicationError) is logged once and marked unexpected', () => {
    const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    const deadlock = Object.assign(new Error('deadlock detected'), { code: '40P01' });
    expect(describeAdjudicationFailure(deadlock, 'c2').kind).toBe('unexpected');
    expect(describeAdjudicationFailure(new AdjudicationError('No employment e1'), 'c3').kind).toBe('unexpected');
    expect(describeAdjudicationFailure(new TypeError('x is undefined'), 'c4').kind).toBe('unexpected');
    expect(error).toHaveBeenCalledTimes(3);
  });
});

describe('adjudicationRunFailures', () => {
  it('only unexpected failures reach the run (so lane health); frozen ones do not', () => {
    const out = adjudicationRunFailures(ORG, [
      { clientPunchId: 'a', detail: 'frozen', kind: 'frozen' },
      { clientPunchId: 'b', detail: 'Error: deadlock detected', kind: 'unexpected' },
    ]);
    expect(out).toHaveLength(1);
    expect(out[0]!.reason).toContain('punch b');
    expect(out[0]!.reason).toContain('deadlock');
  });
});

import { quarantineSentence, EMPLOYMENT_OTHER_STORE_SENTENCE } from '../../src/sync/health';
import { EMPLOYMENT_OTHER_STORE_DETAIL } from '../../src/sync/ingestor';

/** T-663 S-13 - "employment at another store" is told apart from "terminal at another store". MUTANT: both get the wrong-device sentence. */
describe('store_mismatch sentences (S-13)', () => {
  const row = (reasonDetail: string | null) => ({ reasonCode: 'store_mismatch', reasonDetail }) as never;
  it('employment at another store has its own sentence', () => {
    expect(quarantineSentence(row(EMPLOYMENT_OTHER_STORE_DETAIL))).toBe(EMPLOYMENT_OTHER_STORE_SENTENCE);
    expect(EMPLOYMENT_OTHER_STORE_SENTENCE).not.toMatch(/wrong device|different store than the event/i);
  });
  it('a terminal at another store keeps the wrong-device sentence', () => {
    expect(quarantineSentence(row('Terminal "T1" belongs to another store than the one this event claims.'))).toMatch(/wrong device/);
  });
});
