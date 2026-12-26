/** T-777 S6 - what a v1 cash request is to the replay. Made-up documents only. */
import { describe, expect, it } from 'vitest';
import { classifyCashRequest } from '../src/replay/v1-cash-request-fields';

const closed = (over: Record<string, unknown> = {}) => ({
  id: 'R1', storeId: 'S', requestDate: 1, dayKey: '2026-01-05', requestedAmount: 500, releasedAmount: 500, status: 'closed', purpose: 'Market', requesterUid: 'u1', requesterName: 'Test Anna',
  releaseSource: 'office', returnAmount: 120, returnTarget: 'cashier', returnedDayKey: '2026-01-05', ...over,
});

describe('T-777 S6: classifyCashRequest', () => {
  it('lands closed and open with what they hold; releaseVoid* fields kept from a re-release do not void it', () => {
    expect(classifyCashRequest(closed()).state).toBe('land');
    expect(classifyCashRequest(closed({ status: 'open', returnAmount: null, returnTarget: null })).state).toBe('land');
    expect(classifyCashRequest(closed({ releaseVoidedAt: 9, releaseVoidReason: 'x', releaseVoidedByUid: 'y' })).state).toBe('land');
  });

  it('pending, approved and rejected with nothing released moved no money; a voided release that was not redone is voided', () => {
    for (const status of ['pending', 'approved', 'rejected']) expect(classifyCashRequest(closed({ status, releasedAmount: 0, returnAmount: null })).state).toBe('no_money');
    expect(classifyCashRequest(closed({ status: 'approved', releasedAmount: 0, returnAmount: null, releaseVoidedAt: 9 })).state).toBe('voided');
  });

  it('any other state with money released, an unknown status, or a released one with no amount is refused by name', () => {
    expect(classifyCashRequest(closed({ status: 'approved' }))).toMatchObject({ state: 'refused', problem: expect.stringContaining('approved') });
    expect(classifyCashRequest(closed({ status: 'cancelled', releasedAmount: 0 }))).toMatchObject({ state: 'refused', problem: expect.stringContaining('cancelled') });
    expect(classifyCashRequest(closed({ releasedAmount: 0 }))).toMatchObject({ state: 'refused' });
    expect(classifyCashRequest(closed({ releaseSource: 'gold' }))).toMatchObject({ state: 'refused', problem: expect.stringContaining('gold') });
    expect(classifyCashRequest(closed({ returnTarget: null }))).toMatchObject({ state: 'refused' });
  });

  it('a field nobody knows is named', () => {
    expect(classifyCashRequest(closed({ mystery: 'x', also: 0 })).unknown).toEqual(['mystery']);
    expect(classifyCashRequest(closed({ reconciledAt: 1, shortageChargeAmount: 5, coverageDayIds: ['d'] })).unknown).toEqual([]);
  });
});
