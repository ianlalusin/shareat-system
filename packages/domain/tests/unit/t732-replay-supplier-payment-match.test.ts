import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { V1ReplayLinkRow } from '@shareat/db/schema';
import { buildMatchRows, checkedByOf } from '../../src/replay/match-rows';
import { DEFAULT_REPLAY_KINDS, REPLAY_KINDS } from '../../src/replay/kinds';
import { replayPaymentId } from '../../src/replay/supplier-payment';
import { waitingKindOf } from '../../src/replay/constants';
import { classifyPayment, V1_PAYMENT_FIELDS } from '../../../etl/src/replay/v1-payment-fields';

/** T-732 R1b S3: `less.apPaymentsCashier` goes live, the payment field table is total, the id is deterministic, the kind is not on the button. Pure: no database, no Firestore. */
const link = (o: Partial<V1ReplayLinkRow>): V1ReplayLinkRow =>
  ({ id: 'l', orgId: 'o', runId: 'r', kind: 'sales_day', storeId: 's1', businessDate: '2026-12-01', v1Path: 'stores/V1/salesDays/2026-12-01', v1Hash: 'h', state: 'landed', v2Table: 'sales_days', v2Id: 'd', reason: null, v1Amount: '1000.00', v1Checks: null, createdAt: new Date(), ...o }) as V1ReplayLinkRow;
const names = new Map([['s1', 'Lipa']]);
const day = { kind: 'sales_day', storeId: 's1', businessDate: '2026-12-01', count: 1, amount: '1000.00' };
const BUILT = new Set(['sales_day', 'remittance', 'supplier_invoice', 'expense', 'supplier_payment']);
const salesDay = (checks: Record<string, unknown>) => link({ v1Checks: checks });
const pay = (o: Partial<V1ReplayLinkRow> = {}) => link({ kind: 'supplier_payment', v2Table: 'ap_payments', v1Path: 'stores/V1/suppliers/S/payments/P1', v1Amount: '600.00', ...o });
const payTotals = (cashFromCashier: string) => ({ kind: 'supplier_payment', storeId: 's1', businessDate: '2026-12-01', count: 1, amount: '600.00', extra: { allocated: '600.00', unallocated: '0.00', cashFromCashier } });
const cell = (rows: ReturnType<typeof buildMatchRows>, kind: string) => rows.find((r) => r.kind === kind)!;

describe('T-732 S3 match - less.apPaymentsCashier goes live', () => {
  it('is owned by the supplier_payment kind; amber until it has run, then green or red against cashFromCashier (v1 and v2 both shown)', () => {
    expect(checkedByOf('less.apPaymentsCashier')).toBe('supplier_payment');
    const waiting = buildMatchRows({ links: [salesDay({ 'less.apPaymentsCashier': 600 })], v2: [day], storeNames: names, builtKinds: BUILT });
    expect(cell(waiting, 'sales_day')).toMatchObject({ state: 'amber', waiting: ['supplier_payment'] });
    const green = buildMatchRows({ links: [salesDay({ 'less.apPaymentsCashier': 600 }), pay()], v2: [day, payTotals('600.00')], storeNames: names, builtKinds: BUILT });
    expect(cell(green, 'sales_day')).toMatchObject({ state: 'green', waiting: [], mismatches: [] });
    expect(cell(green, 'supplier_payment')).toMatchObject({ state: 'green', v1Count: 1, v2Count: 1 });
    const red = buildMatchRows({ links: [salesDay({ 'less.apPaymentsCashier': 650 }), pay()], v2: [day, payTotals('600.00')], storeNames: names, builtKinds: BUILT });
    expect(cell(red, 'sales_day')).toMatchObject({ state: 'red', mismatches: [{ field: 'less.apPaymentsCashier', v1: '650.00', v2: '600.00' }] });
  });

  it('a finished run covering the day counts as "has run": v1 paid cash from the till, v2 holds none = red; a payment from another account is not till cash', () => {
    const run = [{ kinds: ['supplier_payment'], storeIds: [], dateFrom: '2026-12-01', dateTo: '2026-12-31' }];
    const rows = buildMatchRows({ links: [salesDay({ 'less.apPaymentsCashier': 600 })], v2: [day], storeNames: names, builtKinds: BUILT, coveredRuns: run });
    expect(cell(rows, 'sales_day')).toMatchObject({ state: 'red', mismatches: [{ field: 'less.apPaymentsCashier', v1: '600.00', v2: '0.00' }] });
    const office = buildMatchRows({ links: [salesDay({ 'less.apPaymentsCashier': 600 }), pay()], v2: [day, payTotals('0.00')], storeNames: names, builtKinds: BUILT });
    expect(cell(office, 'sales_day').state).toBe('red');
  });

  it('payments that wait (expense not yet posted) make the day amber, not red, even though v2 holds less than v1 paid from the till (one payment landed, one waits)', () => {
    const early = pay({ state: 'refused', v2Table: null, v2Id: null, reason: 'expense(s) not yet posted: 1 of the expenses it settles still wait for their invoices to be verified', v1Amount: null });
    const rows = buildMatchRows({ links: [salesDay({ 'less.apPaymentsCashier': 1200 }), pay(), early], v2: [day, payTotals('600.00')], storeNames: names, builtKinds: BUILT });
    expect(cell(rows, 'sales_day')).toMatchObject({ state: 'amber', waiting: ['invoice_verification'], mismatches: [] });
  });

  it('voided in v1 is grey (expected) and an early payment is amber waiting for its expenses; neither turns the cell red', () => {
    const voided = pay({ v1Path: 'stores/V1/suppliers/S/payments/P2', state: 'refused', v2Table: null, v2Id: null, reason: 'voided in v1 (typo): v2 keeps no live payment for it', v1Amount: null });
    const early = pay({ v1Path: 'stores/V1/suppliers/S/payments/P3', state: 'refused', v2Table: null, v2Id: null, reason: 'expense(s) not yet posted: 1 of the expenses it settles still wait for their invoices to be verified', v1Amount: null });
    const rows = buildMatchRows({ links: [pay(), voided], v2: [payTotals('600.00')], storeNames: names, builtKinds: BUILT });
    expect(cell(rows, 'supplier_payment')).toMatchObject({ state: 'green', expected: 1, refused: 0 });
    const waits = buildMatchRows({ links: [pay(), early], v2: [payTotals('600.00')], storeNames: names, builtKinds: BUILT });
    expect(cell(waits, 'supplier_payment')).toMatchObject({ state: 'amber', waiting: ['invoice_verification'], refused: 0 });
    expect(waitingKindOf('expense(s) not replayed yet: 1 of the expenses it settles must be run first')).toBe('expense');
  });
});

describe('T-732 S3 - classification is total, the id is deterministic, the kind is not on the button', () => {
  it('every v1 payment field has a class; an unknown field (also inside allocations) is reported; a voided payment is detected', () => {
    for (const [name, rule] of Object.entries(V1_PAYMENT_FIELDS)) expect(['own', 'check', 'kept'], name).toContain(rule.disposition);
    for (const [name, rule] of Object.entries(V1_PAYMENT_FIELDS)) if (rule.disposition === 'check') expect(rule.by, name).toBeTruthy();
    const v = classifyPayment({ amount: 10, dayKey: '2026-12-01', mystery: 1, allocations: [{ apId: 'E', amountApplied: 10, weird: 2 }], mirrorId: 'bpay_1' });
    expect(v.unknown).toEqual(['mystery', 'allocations.weird']);
    expect(v.checks).toEqual({ mirrorId: 'bpay_1' });
    expect(classifyPayment({ status: 'voided', voidReason: 'typo' })).toMatchObject({ voided: true, voidReason: 'typo' });
    expect(classifyPayment({ isDeleted: true }).voided).toBe(true);
  });

  it('the v2 payment id is a stable uuid v5 of org + v1 path (same in, same out; either changing changes it)', () => {
    const a = replayPaymentId('org-1', 'stores/V1/suppliers/S/payments/P1');
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(replayPaymentId('org-1', 'stores/V1/suppliers/S/payments/P1')).toBe(a);
    expect(replayPaymentId('org-2', 'stores/V1/suppliers/S/payments/P1')).not.toBe(a);
    expect(replayPaymentId('org-1', 'stores/V1/suppliers/S/payments/P2')).not.toBe(a);
    const g1 = replayPaymentId('org-1', 'stores/V1/suppliers/S/payments/P1', 1);
    expect(g1).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(g1).not.toBe(a);
    expect(replayPaymentId('org-1', 'stores/V1/suppliers/S/payments/P1', 0)).toBe(a);
  });

  it('is registered at order 50, after expenses, is NOT a default kind and the ERP button replays DEFAULT_REPLAY_KINDS only', () => {
    expect(REPLAY_KINDS['supplier_payment']!.order).toBe(50);
    expect(DEFAULT_REPLAY_KINDS).toEqual(['sales_day']);
    const actions = readFileSync('apps/erp/src/app/replay/actions.ts', 'utf8');
    expect(actions).toMatch(/mode === 'replay' \? \[\.\.\.DEFAULT_REPLAY_KINDS\]/);
  });

  it('never writes to v1: the kind and its field table hold no write call', () => {
    for (const f of ['packages/domain/src/replay/supplier-payment.ts', 'packages/etl/src/replay/v1-payment-fields.ts']) {
      expect(readFileSync(f, 'utf8'), f).not.toMatch(/\.(set|delete)\(|getFirestore|firebase|getStorage/i);
    }
  });
});
