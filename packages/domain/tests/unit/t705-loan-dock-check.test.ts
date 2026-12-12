/**
 * T-705 R3 + R6 (pure part): the loan check counts a loan-dock statement, and shows a blocker when the paying store's own file arrives while the statement stands.
 * Real figures: the Grab loan 9919242613606441 takes 1,771.88 a day, 1,388.25 from Lipa and 383.63 from Malvar. Malvar has no file.
 */
import { describe, expect, it } from 'vitest';
import { money } from '@shareat/core/money';
import { checkLoanDay, loanCheckForViewer } from '../../src/settlement-intake/loan-check';

const LIPA = { storeId: '10000000-0000-4000-8000-00000000a001', storeName: 'Lipa' };
const MALVAR = { storeId: '10000000-0000-4000-8000-00000000a002', storeName: 'Malvar' };
const LOAN = '20000000-0000-4000-8000-00000000b001';
const DATE = '2026-12-01';

const loan = () => ({
  loanId: LOAN, name: 'Grab Quick Cash', ownerStoreId: LIPA.storeId, ownerStoreName: 'Lipa', startDate: '2026-10-12',
  repaymentAmount: money('1771.88'), outstandingBefore: money('120000.00'),
});
const lipaRow = { key: 'row-lipa', storeId: LIPA.storeId, amount: money('1388.25'), loanId: null };
const statement = (over: Record<string, unknown> = {}) => ({
  id: '30000000-0000-4000-8000-00000000c001', loanId: LOAN, payingStoreId: MALVAR.storeId, payingStoreName: 'Malvar', salesDate: DATE, amount: money('383.63'), ...over,
});
const base = { salesDate: DATE, loans: [loan()], storesNeedingFile: [], storesWithFile: new Set([LIPA.storeId]) };

describe('T-705 R3 - the loan check counts an unreversed statement', () => {
  it('without a statement the files fall short and the day is a mismatch', () => {
    const r = checkLoanDay({ ...base, rows: [lipaRow] });
    expect(r.status).toBe('mismatch');
    expect(r.sentence).toContain('The files take 1,388.25 but the loans expect 1,771.88');
  });

  it('1,388.25 + a 383.63 statement is ok, and the statement is not a row of any store', () => {
    const r = checkLoanDay({ ...base, rows: [lipaRow], statements: [statement()] });
    expect(r.status).toBe('ok');
    expect(r.blocking).toBe(false);
    expect(r.total).toBe('1771.88');
    expect(r.byLoan[0]?.allocated).toBe('1771.88');
    // Lipa's legs come only from Lipa's own rows: the one allocation is Lipa's 1,388.25, and no statement key leaks into allocations or rowStoreIds
    expect(r.allocations).toEqual([{ rowKey: 'row-lipa', loanId: LOAN, amount: '1388.25' }]);
    expect(Object.keys(r.rowStoreIds)).toEqual(['row-lipa']);
    expect(r.dockConflicts).toEqual([]);
  });

  it('a statement of ANOTHER date does not count', () => {
    const r = checkLoanDay({ ...base, rows: [lipaRow], statements: [statement({ salesDate: '2026-11-30' })] });
    expect(r.status).toBe('mismatch');
  });

  it('a store that has a statement is not waited on for a file', () => {
    const r = checkLoanDay({
      ...base, rows: [lipaRow], statements: [statement()],
      storesNeedingFile: [{ storeId: LIPA.storeId, storeName: 'Lipa' }, { storeId: MALVAR.storeId, storeName: 'Malvar' }],
    });
    expect(r.status).toBe('ok');
    expect(r.waitingOn).toEqual([]);
  });

  it('a manager still sees no company-wide amount and no own line for the statement', () => {
    const r = checkLoanDay({ ...base, rows: [lipaRow], statements: [statement()] });
    const view = loanCheckForViewer(r, { isAdmin: false, storeIds: new Set([MALVAR.storeId]) });
    expect(view.ownLines).toEqual([]);
    expect(JSON.stringify(view)).not.toContain('383.63');
  });
});

describe('T-705 R6 - the paying store files its own payout while a statement stands', () => {
  const malvarRow = { key: 'row-malvar', storeId: MALVAR.storeId, amount: money('383.63'), loanId: null };

  it('shows a blocker with the amount and date, and names the statement', () => {
    const r = checkLoanDay({ ...base, rows: [lipaRow, malvarRow], storesWithFile: new Set([LIPA.storeId, MALVAR.storeId]), statements: [statement()] });
    expect(r.status).toBe('mismatch');
    expect(r.blocking).toBe(true);
    expect(r.sentence).toBe('₱383.63 of this loan was already recorded by an admin statement on 1 Dec 2026. Reverse that statement before approving this file.');
    expect(r.dockConflicts).toEqual([{ statementId: statement().id, loanId: LOAN, storeId: MALVAR.storeId, amount: '383.63', salesDate: DATE }]);
  });

  it('is a blocker even when the amounts would otherwise add up to exactly the loan (no silent double count)', () => {
    // Lipa 1,004.62 + Malvar 383.63 + statement 383.63 = 1,771.88 is exact, and still blocked: Malvar's 383.63 is in the statement too
    const r = checkLoanDay({
      ...base, rows: [{ ...lipaRow, amount: money('1004.62') }, malvarRow], storesWithFile: new Set([LIPA.storeId, MALVAR.storeId]), statements: [statement()],
    });
    expect(r.status).toBe('mismatch');
    expect(r.dockConflicts).toHaveLength(1);
  });

  it('once the statement is reversed (not passed in) Malvar\'s file is judged on its own', () => {
    const r = checkLoanDay({ ...base, rows: [lipaRow, malvarRow], storesWithFile: new Set([LIPA.storeId, MALVAR.storeId]) });
    expect(r.status).toBe('ok');
    expect(r.dockConflicts).toEqual([]);
  });
});
