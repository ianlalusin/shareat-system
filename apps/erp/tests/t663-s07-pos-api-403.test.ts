import { describe, expect, it, vi } from 'vitest';
import { AuthorizationError } from '@shareat/auth';

vi.mock('@/lib/session', () => ({ readPosTabletToken: async () => null }));
import { guarded, POS_NOT_ALLOWED } from '../src/lib/pos-api';

/** T-663 S-07 - an AuthorizationError with no userMessage is a 403, not a 500. MUTANT: the old `&& err.userMessage` guard (500). */
describe('guarded: AuthorizationError', () => {
  it('without a userMessage -> 403 with the generic sentence', async () => {
    const res = await guarded('t', async () => { throw new AuthorizationError('no cap', 'manage_pos' as never); });
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe(POS_NOT_ALLOWED);
  });
  it('with a userMessage -> 403 with its own sentence', async () => {
    const res = await guarded('t', async () => { throw new AuthorizationError('no cap', 'manage_pos' as never, 'Ask a manager.'); });
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe('Ask a manager.');
  });
  it('an unknown error is still a 500', async () => {
    expect((await guarded('t', async () => { throw new Error('boom'); })).status).toBe(500);
  });
});
