import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * T-788 B (DEF-1060) - the card code shares the member search's limit: 30 a minute per signed-in person, one count for both. The limiter is the real one; the session, the
 * store check and the domain are stand-ins.
 */
const state = vi.hoisted(() => ({ person: 'person-a', find: vi.fn(), issue: vi.fn() }));
vi.mock('@/lib/session', () => ({ requireActor: async () => ({ orgId: 'org-1', personId: state.person }) }));
vi.mock('@/lib/constraint-messages', () => ({ actionErrorMessage: () => 'failed' }));
vi.mock('../src/app/expenses/lib', () => ({ withOrgPrincipal: async (_o: string, fn: (tx: unknown) => unknown) => fn({}) }));
vi.mock('../src/app/pos/_shell/action-store', () => ({ actionStore: async () => ({ storeId: 'store-1' }) }));
vi.mock('@shareat/domain', async () => ({
  findLoyaltyMembers: (...a: unknown[]) => state.find(...a),
  issueCardCodeAtTill: (...a: unknown[]) => state.issue(...a),
  applyLoyaltyCodeToBill: vi.fn(),
  linkLoyaltyCard: vi.fn(),
  readLoyaltyBill: vi.fn(),
  removeLoyaltyCardFromBill: vi.fn(),
  removeLoyaltyRewardFromBill: vi.fn(),
  t760RateLimiters: (await import('../../../packages/domain/src/attendance/face-rate-limit')).t760RateLimiters,
}));
import { t760RateLimiters } from '../../../packages/domain/src/attendance/face-rate-limit';
import { findLoyaltyMembersAction, issueCardCodeAction } from '../src/app/pos/loyalty/actions';

const code = () => issueCardCodeAction({ storeId: 's', phone: '09170000000' });
const refused = { ok: false, error: 'Too many tries. Wait a minute.' };

beforeEach(() => {
  state.person = 'person-a';
  state.find.mockReset().mockResolvedValue([]);
  state.issue.mockReset().mockResolvedValue({ code: 'x' });
  t760RateLimiters().memberLookup.reset();
});

describe('T-788 card code limit', () => {
  it('the 31st code in a minute is refused and never reaches the domain [kills: no limit]', async () => {
    for (let i = 0; i < 30; i++) expect((await code()).ok).toBe(true);
    expect(await code()).toEqual(refused);
    expect(state.issue).toHaveBeenCalledTimes(30);
  });
  it('searches and codes share one count [kills: a second bucket]', async () => {
    for (let i = 0; i < 29; i++) await findLoyaltyMembersAction({ storeId: 's', query: 'mia' });
    expect((await code()).ok).toBe(true);
    expect(await code()).toEqual(refused);
    expect((await findLoyaltyMembersAction({ storeId: 's', query: 'mia' })).ok).toBe(false);
    expect(state.issue).toHaveBeenCalledTimes(1);
  });
  it('another person is not affected [kills: one bucket for everybody]', async () => {
    for (let i = 0; i < 31; i++) await code();
    state.person = 'person-b';
    expect((await code()).ok).toBe(true);
  });
});
