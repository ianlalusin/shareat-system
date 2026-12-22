/**
 * /sales-days/receipts server actions: the preview reads through the office path (`receiptPaperForReview`, not the till-only `receiptPaperOf`),
 * and the senior/PWD ID number is masked before it leaves the server. Reprint stays on `recordReceiptReprint` (record_sale).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { review, tillOnly } = vi.hoisted(() => ({ review: vi.fn(), tillOnly: vi.fn() }));
vi.mock('@shareat/domain', () => ({ receiptPaperForReview: review, receiptPaperOf: tillOnly, recordReceiptReprint: vi.fn(), maskIdNumber: (s: string) => `••••${s.slice(-4)}` }));
vi.mock('@/lib/session', () => ({ requireActor: async () => ({ orgId: 'o', personId: 'p' }) }));
vi.mock('../src/app/expenses/lib', () => ({ withOrgPrincipal: async (_o: string, f: (tx: unknown) => unknown) => f({}) }));
vi.mock('@/lib/constraint-messages', () => ({ actionErrorMessage: () => 'refused' }));

import { salesDayReceiptPaperAction } from '../src/app/sales-days/receipts/actions';

const ids = { storeId: '22222222-2222-4222-8222-222222222222', receiptId: '11111111-1111-4111-8111-111111111111' };

beforeEach(() => vi.clearAllMocks());

describe('salesDayReceiptPaperAction', () => {
  it('reads through receiptPaperForReview and masks the senior/PWD ID number [kills: till-only read, full ID leaves the server]', async () => {
    review.mockResolvedValue({ diners: [{ dinerNo: 1, kind: 'senior', holderName: 'Lolita R.', idNumber: 'OSCA-12345678' }] });
    const res = await salesDayReceiptPaperAction(ids);
    expect(review).toHaveBeenCalledTimes(1);
    expect(tillOnly).not.toHaveBeenCalled();
    expect(res.ok && res.paper.diners[0]!.idNumber).toBe('••••5678');
    expect(JSON.stringify(res)).not.toContain('12345678');
  });
});
