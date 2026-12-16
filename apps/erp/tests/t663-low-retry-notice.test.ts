import { describe, expect, it } from 'vitest';
import { retryNotice } from '../src/app/attendance/lane/retry-notice';

/** T-663 LOW - a retry stopped by a temporary database fault shows the real reason, not "unknown". MUTANT: the old `stillStuckBecause ?? 'unknown'`. */
describe('retry notice', () => {
  it('a transient stop shows the real reason, not "unknown"', () => {
    const t = retryNotice({ stillStuckBecause: null, transientReason: '[08006] connection failure' });
    expect(t).toContain('[08006] connection failure');
    expect(t).not.toContain('unknown');
    expect(retryNotice({ stillStuckBecause: 'malformed', transientReason: null })).toContain('malformed');
  });
});
