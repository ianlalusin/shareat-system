import { describe, expect, it } from 'vitest';
import { money, type Money } from '@shareat/core/money';
import { shapeApAging, shapeArAging, shapeBalanceSheet, shapeCashFlow, shapeTrialBalance } from '../../src/ask-erp/shape';
import { systemPrompt } from '../../src/ask-erp/index';

/** T-706 R2 (the pure half): the books are narrow projections, an unbalanced ledger shows its difference, and the prompt tells the model to look at findings when it does not tie. */
const m = (v: string): Money => money(v);
const line = (accountName: string, amount: string) => ({ accountName, amount: m(amount) });

describe('T-706 balanceSheet shape', () => {
  it('an unbalanced sheet reports ties=false and the non-zero difference, assets minus liabilities plus equity [kills: a difference that is always zero]', () => {
    const out = shapeBalanceSheet({ assetLines: [line('Cash', '1500.00')], assets: m('1500.00'), liabilityLines: [line('Payables', '300.00')], liabilities: m('300.00'), equityLines: [line('Capital', '1000.00')], equity: m('1000.00'), ties: false }, '2026-12-12');
    expect(out).toMatchObject({ asOf: '2026-12-12', totalAssets: '₱1,500.00', liabilitiesPlusEquity: '₱1,300.00', difference: '₱200.00', ties: false });
    const under = shapeBalanceSheet({ assetLines: [], assets: m('0'), liabilityLines: [line('Payables', '50.00')], liabilities: m('50.00'), equityLines: [], equity: m('0'), ties: false }, '2026-12-12');
    expect(under).toMatchObject({ difference: '-₱50.00', ties: false });
  });

  it('keeps the biggest lines (by size, contra-assets included) and says how many were left out [kills: a cut list shown as the whole]', () => {
    const lines = Array.from({ length: 11 }, (_, i) => line(`Asset ${i}`, `${(i + 1) * 10}.00`));
    lines.push(line('Accumulated depreciation', '-500.00'));
    const out = shapeBalanceSheet({ assetLines: lines, assets: m('0'), liabilityLines: [], liabilities: m('0'), equityLines: [], equity: m('0'), ties: true }, '2026-12-12');
    const rows = out.biggestAssets as { account: string }[];
    expect(rows).toHaveLength(8);
    expect(rows[0]?.account).toBe('Accumulated depreciation');
    expect(out.assetLinesNotShown).toBe(4);
  });
});

describe('T-706 trialBalance shape', () => {
  const tl = (code: string, debit: string, credit: string, balance: string) => ({ accountCode: code, accountName: `Account ${code}`, accountType: 'asset', debit: m(debit), credit: m(credit), balance: m(balance) });

  it('a trial balance that does not tie shows both totals and the difference [kills: ties reported without the gap]', () => {
    const out = shapeTrialBalance({ lines: [tl('1110', '100.00', '0', '100.00'), tl('4100', '0', '90.00', '-90.00')], totalDebit: m('100.00'), totalCredit: m('90.00'), ties: false });
    expect(out).toMatchObject({ totalDebit: '₱100.00', totalCredit: '₱90.00', difference: '₱10.00', ties: false, accountCount: 2 });
  });

  it('lists the twelve largest balances and counts the rest [kills: an unbounded list]', () => {
    const lines = Array.from({ length: 15 }, (_, i) => tl(`${1000 + i}`, `${i + 1}.00`, '0', `${i + 1}.00`));
    const out = shapeTrialBalance({ lines, totalDebit: m('120.00'), totalCredit: m('120.00'), ties: true });
    expect((out.largestBalances as unknown[]).length).toBe(12);
    expect(out.accountsNotShown).toBe(3);
  });
});

describe('T-706 the prompt', () => {
  it('tells the model to call openFindings when the books do not tie, and what to name [kills: the instruction dropped]', () => {
    const p = systemPrompt('2026-12-12', ['Test Store A (T1)']);
    expect(p).toMatch(/balance sheet or the trial balance does not tie/);
    expect(p).toMatch(/openFindings/);
    for (const k of ['trial balance drift', 'due-from and due-to', 'unposted sales days', 'POS feed drift']) expect(p).toContain(k);
  });
});

describe('T-706 cash flow and aging shapes', () => {
  const t = (cur: string, d1: string, d31: string, d61: string, d90: string, total: string) => ({ current: m(cur), d1to30: m(d1), d31to60: m(d31), d61to90: m(d61), d90plus: m(d90), total: m(total) });

  it('cash flow: a gap between the change in cash and the cash balances is shown, not hidden [kills: reconciles always true]', () => {
    const out = shapeCashFlow({ netIncome: m('10.00'), operatingLines: [line('A', '5.00'), line('B', '-9.00')], operating: m('-4.00'), investingLines: [line('Equipment', '-2.00')], investing: m('-2.00'), financingLines: [], financing: m('0'), netChangeInCash: m('-6.00'), actualCashChange: m('-5.00'), reconciles: false });
    expect(out).toMatchObject({ netChangeInCash: '-₱6.00', actualChangeInCashBalances: '-₱5.00', reconcilesWithCashBalances: false, investingLines: [{ account: 'Equipment', amount: '-₱2.00' }] });
    expect((out.biggestOperatingLines as { account: string }[])[0]?.account).toBe('B');
  });

  it('AP aging names the biggest suppliers by total, an unknown supplier is "a supplier", and the cut is counted [kills: unnamed or unbounded suppliers]', () => {
    const rows = Array.from({ length: 10 }, (_, i) => ({ supplierId: `s${i}`, ...t('0', '0', '0', '0', '0', `${(i + 1) * 100}.00`) }));
    const out = shapeApAging({ rows, totals: t('0', '0', '0', '0', '0', '5500.00'), controlBalance: m('5400.00'), reconciles: false }, (id) => (id === 's9' ? 'Meat Co' : null));
    expect(out).toMatchObject({ agreesWithBooks: false, booksSayOwed: '₱5,400.00', supplierCount: 10, suppliersNotShown: 2, owedToSuppliers: { total: '₱5,500.00' } });
    const top = out.biggestSuppliers as { supplier: string; total: string }[];
    expect(top[0]).toMatchObject({ supplier: 'Meat Co', total: '₱1,000.00' });
    expect(top[1]?.supplier).toBe('a supplier');
  });

  it('AR aging counts customers and never names or lists them; delivery platforms are named [kills: customer names or ids in the answer]', () => {
    const rows = [{ customerId: 'c-secret-1', customerName: 'Juan Dela Cruz', ...t('0', '0', '0', '0', '0', '70.00') }];
    const out = shapeArAging({ rows, totals: t('70.00', '0', '0', '0', '0', '70.00'), controlBalance: m('70.00'), reconciles: true, platform: { rows: [{ channelName: 'Grab', ...t('5.00', '0', '0', '0', '1.00', '6.00') }], totals: t('5.00', '0', '0', '0', '1.00', '6.00'), controlBalance: m('6.00'), reconciles: true, waitingForVerification: 2 } });
    const json = JSON.stringify(out);
    expect(json).not.toContain('c-secret-1');
    expect(json).not.toContain('Juan');
    expect(out).toMatchObject({ customersWithBalance: 1, owedByCustomers: { total: '₱70.00' }, platforms: [{ platform: 'Grab', over90days: '₱1.00', total: '₱6.00' }], salesDaysWaitingForVerification: 2 });
  });
});
