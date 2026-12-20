import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * T-760 S-22 - a cashier's member look-ups are limited to 30 a minute per signed-in person. The 31st is refused with one plain sentence and the domain is not called; another person
 * has their own allowance. The limiter is the real one; the session, the store check and the domain are stand-ins.
 */
const state = vi.hoisted(() => ({ person: 'person-a', find: vi.fn() }));
vi.mock('@/lib/session', () => ({ requireActor: async () => ({ orgId: 'org-1', personId: state.person }) }));
vi.mock('@/lib/constraint-messages', () => ({ actionErrorMessage: () => 'failed' }));
vi.mock('../src/app/expenses/lib', () => ({ withOrgPrincipal: async (_o: string, fn: (tx: unknown) => unknown) => fn({}) }));
vi.mock('../src/app/pos/_shell/action-store', () => ({ actionStore: async () => ({ storeId: 'store-1' }) }));
vi.mock('@shareat/domain', async () => ({
  findLoyaltyMembers: (...a: unknown[]) => state.find(...a),
  applyLoyaltyCodeToBill: vi.fn(),
  linkLoyaltyCard: vi.fn(),
  readLoyaltyBill: vi.fn(),
  removeLoyaltyCardFromBill: vi.fn(),
  removeLoyaltyRewardFromBill: vi.fn(),
  t760RateLimiters: (await import('../../../packages/domain/src/attendance/face-rate-limit')).t760RateLimiters,
}));
import { t760RateLimiters } from '../../../packages/domain/src/attendance/face-rate-limit';
import { findLoyaltyMembersAction } from '../src/app/pos/loyalty/actions';

beforeEach(() => {
  state.person = 'person-a';
  state.find.mockReset();
  state.find.mockResolvedValue([]);
  t760RateLimiters().memberLookup.reset();
});

describe('T-760 S-22 cashier member look-ups', () => {
  it('the 31st look-up in a minute is refused and never reaches the domain [kills: no limit]', async () => {
    for (let i = 0; i < 30; i++) expect((await findLoyaltyMembersAction({ storeId: 's', query: 'mia' })).ok).toBe(true);
    expect(state.find).toHaveBeenCalledTimes(30);
    const over = await findLoyaltyMembersAction({ storeId: 's', query: 'mia' });
    expect(over).toEqual({ ok: false, error: 'Too many searches. Wait a minute.' });
    expect(state.find).toHaveBeenCalledTimes(30);
  });
  it('another signed-in person has their own allowance [kills: one shared bucket]', async () => {
    for (let i = 0; i < 31; i++) await findLoyaltyMembersAction({ storeId: 's', query: 'mia' });
    state.person = 'person-b';
    expect((await findLoyaltyMembersAction({ storeId: 's', query: 'mia' })).ok).toBe(true);
  });
});
