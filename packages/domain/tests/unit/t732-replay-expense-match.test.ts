import { describe, expect, it } from 'vitest';
import type { V1ReplayLinkRow } from '@shareat/db/schema';
import { buildMatchRows } from '../../src/replay/match-rows';
import { classifyReceipt } from '../../../etl/src/replay/v1-receipt-fields';
import { MAX_V1_PHOTO_BYTES, preparePhoto, type V1PhotoReader } from '../../src/replay/photo';
import { dateTypeProblem, photoPathOnly, receiptDateTypeProblem } from '../../src/replay/supplier-invoice';
import { classifyStorageFailure, parsePhotoRef, readerOver, V1_ERP_BUCKET } from '../../src/replay/photo-live';
import { waitingKindOf } from '../../src/replay/constants';

/** T-732 R1b S2: the R1a expense checks go live (amber -> green / red), drafts, group totals, waits, and the live photo reader's pure parts. No Firestore, no Storage. */
const link = (o: Partial<V1ReplayLinkRow>): V1ReplayLinkRow =>
  ({ id: 'l', orgId: 'o', runId: 'r', kind: 'sales_day', storeId: 's1', businessDate: '2026-12-01', v1Path: 'stores/V1/salesDays/2026-12-01', v1Hash: 'h', state: 'landed', v2Table: 'sales_days', v2Id: 'd', reason: null, v1Amount: '1000.00', v1Checks: null, createdAt: new Date(), ...o }) as V1ReplayLinkRow;
const names = new Map([['s1', 'Lipa']]);
const day = { kind: 'sales_day', storeId: 's1', businessDate: '2026-12-01', count: 1, amount: '1000.00' };
const exp = (o: Partial<V1ReplayLinkRow> = {}) => link({ kind: 'expense', v2Table: 'expenses', v1Path: 'stores/V1/expenses/E1', v1Amount: '400.00', v1Checks: { v1Group: 'COGS', receiptId: 'R1' }, ...o });
const expTotals = (extra: Record<string, string> = {}, amount = '400.00', count = 1) => ({ kind: 'expense', storeId: 's1', businessDate: '2026-12-01', count, amount, extra: { posted: String(count), draft: '0', cashierCash: '400.00', 'group.COGS': amount, ...extra } });
const cell = (rows: ReturnType<typeof buildMatchRows>, kind: string) => rows.find((r) => r.kind === kind)!;
const BUILT = new Set(['sales_day', 'remittance', 'supplier_invoice', 'expense']);

describe('T-732 S2 match - the R1a expense checks go live', () => {
  const salesDay = (checks: Record<string, unknown>) => link({ v1Checks: checks });

  it('amber while the expense kind has not run; green when it landed and cashier cash equals v1', () => {
    const waiting = buildMatchRows({ links: [salesDay({ 'less.cashierExpense': 400 })], v2: [day], storeNames: names, builtKinds: BUILT });
    expect(cell(waiting, 'sales_day')).toMatchObject({ state: 'amber', waiting: ['expense'] });
    const done = buildMatchRows({ links: [salesDay({ 'less.cashierExpense': 400 }), exp()], v2: [day, expTotals()], storeNames: names, builtKinds: BUILT });
    expect(cell(done, 'sales_day')).toMatchObject({ state: 'green', waiting: [], mismatches: [] });
    expect(cell(done, 'expense').state).toBe('green');
  });

  it('red with v1 against v2 when the cashier cash differs', () => {
    const rows = buildMatchRows({ links: [salesDay({ 'less.cashierExpense': 450 }), exp()], v2: [day, expTotals()], storeNames: names, builtKinds: BUILT });
    expect(cell(rows, 'sales_day')).toMatchObject({ state: 'red', mismatches: [{ field: 'less.cashierExpense', v1: '450.00', v2: '400.00' }] });
  });

  it('a finished run that covers the day counts as "has run" even with no landed expense: v1 spent cash, v2 holds none = red', () => {
    const run = [{ kinds: ['expense'], storeIds: [], dateFrom: '2026-12-01', dateTo: '2026-12-31' }];
    const rows = buildMatchRows({ links: [salesDay({ 'less.cashierExpense': 400 })], v2: [day], storeNames: names, builtKinds: BUILT, coveredRuns: run });
    expect(cell(rows, 'sales_day')).toMatchObject({ state: 'red', mismatches: [{ field: 'less.cashierExpense', v1: '400.00', v2: '0.00' }] });
    // a run for another store, another kind or another range does not count
    for (const other of [{ ...run[0]!, storeIds: ['s2'] }, { ...run[0]!, kinds: ['sales_day'] }, { ...run[0]!, dateFrom: '2026-12-02' }]) {
      expect(cell(buildMatchRows({ links: [salesDay({ 'less.cashierExpense': 400 })], v2: [day], storeNames: names, builtKinds: BUILT, coveredRuns: [other] }), 'sales_day').state).toBe('amber');
    }
  });

  it('online deductions are compared per v2 money account; an unlinked account says so', () => {
    const accountOf = (_s: string, a: string) => (a === 'WALLET-1' ? 'acc-1' : undefined);
    const checks = salesDay({ 'less.onlineDeductionsByAccount': { 'WALLET-1': 200 } });
    const ok = buildMatchRows({ links: [checks, exp()], v2: [day, expTotals({ 'online.acc-1': '200.00' })], storeNames: names, builtKinds: BUILT, accountOf });
    expect(cell(ok, 'sales_day').state).toBe('green');
    const bad = buildMatchRows({ links: [checks, exp()], v2: [day, expTotals({ 'online.acc-1': '150.00' })], storeNames: names, builtKinds: BUILT, accountOf });
    expect(cell(bad, 'sales_day').mismatches).toEqual([{ field: 'less.onlineDeductionsByAccount.WALLET-1', v1: '200.00', v2: '150.00' }]);
    const unlinked = buildMatchRows({ links: [salesDay({ 'less.onlineDeductionsByAccount': { OTHER: 10 } }), exp()], v2: [day, expTotals()], storeNames: names, builtKinds: BUILT, accountOf });
    expect(cell(unlinked, 'sales_day').mismatches).toEqual([{ field: 'less.onlineDeductionsByAccount.OTHER', v1: '10.00', v2: 'account not linked' }]);
  });

  it('a difference while the day has DRAFT expenses is amber (waiting for invoices to be verified), not red; the expense cell shows the drafts chip', () => {
    const rows = buildMatchRows({ links: [salesDay({ 'less.cashierExpense': 400 }), exp()], v2: [day, expTotals({ draft: '1', posted: '0', cashierCash: '0.00' })], storeNames: names, builtKinds: BUILT });
    expect(cell(rows, 'sales_day')).toMatchObject({ state: 'amber', waiting: ['invoice_verification'], mismatches: [] });
    expect(cell(rows, 'expense')).toMatchObject({ state: 'amber', waiting: ['invoice_verification'] });
    expect(cell(rows, 'expense').flags[0]).toMatch(/1 draft waits for their invoice to be verified/);
  });

  it('the supplier-payment check (less.apPaymentsCashier) waits while its kind is not built (the S2 BUILT set)', () => {
    const rows = buildMatchRows({ links: [salesDay({ 'less.apPaymentsCashier': 100 })], v2: [day], storeNames: names, builtKinds: BUILT });
    expect(cell(rows, 'sales_day')).toMatchObject({ state: 'amber', waiting: ['supplier_payment'] });
  });
});

describe('T-732 S2 match - the expense cell', () => {
  it('v1 group totals against v2 category groups: equal is green, a difference is red and named', () => {
    expect(cell(buildMatchRows({ links: [exp()], v2: [expTotals()], storeNames: names, builtKinds: BUILT }), 'expense').state).toBe('green');
    const bad = cell(buildMatchRows({ links: [exp()], v2: [expTotals({ 'group.COGS': '0.00', 'group.OPEX': '400.00' })], storeNames: names, builtKinds: BUILT }), 'expense');
    expect(bad.state).toBe('red');
    expect(bad.mismatches).toEqual([{ field: 'group COGS', v1: '400.00', v2: '0.00' }, { field: 'group OPEX', v1: '0.00', v2: '400.00' }]);
  });

  it('a record refused only because it is early is not a v1 record of the cell: amber, never red; a real refusal is red; expected ones are grey', () => {
    const early = exp({ v1Path: 'stores/V1/expenses/E2', state: 'refused', v2Table: null, v2Id: null, reason: 'its invoice is not replayed yet: run the supplier invoices first', v1Checks: null });
    const rows = buildMatchRows({ links: [exp(), early], v2: [expTotals()], storeNames: names, builtKinds: BUILT });
    expect(cell(rows, 'expense')).toMatchObject({ state: 'amber', refused: 0, waiting: ['supplier_invoice'], v1Count: 1 });
    const real = exp({ v1Path: 'stores/V1/expenses/E3', state: 'refused', v2Table: null, v2Id: null, reason: 'category COGS/X is not in v2', v1Checks: null });
    expect(cell(buildMatchRows({ links: [exp(), real], v2: [expTotals()], storeNames: names, builtKinds: BUILT }), 'expense')).toMatchObject({ state: 'red', refused: 1 });
    const grey = exp({ v1Path: 'stores/V1/expenses/E4', state: 'refused', v2Table: null, v2Id: null, reason: 're-made by a v2 job: v1 wrote this depreciation entry itself', v1Checks: null });
    expect(cell(buildMatchRows({ links: [exp(), grey], v2: [expTotals()], storeNames: names, builtKinds: BUILT }), 'expense')).toMatchObject({ state: 'green', expected: 1, refused: 0 });
  });

  it('waitingKindOf names the kind a wait is for', () => {
    expect(waitingKindOf('its invoice is not replayed yet: run the supplier invoices first')).toBe('supplier_invoice');
    expect(waitingKindOf('cash request not replayed yet: run the cash requests first')).toBe('cash_request');
    expect(waitingKindOf('category X is not in v2')).toBeUndefined();
    expect(waitingKindOf(null)).toBeUndefined();
  });
});

describe('T-732 S2 live photo reader (pure parts; nothing touches Storage)', () => {
  it('reads ONLY an object path inside the v1 ERP bucket: a bare path, or a reference naming exactly that bucket; any other host, bucket or path trick is null', () => {
    const B = V1_ERP_BUCKET;
    expect(parsePhotoRef('receipts/a.jpg')).toEqual({ bucket: B, object: 'receipts/a.jpg' });
    expect(parsePhotoRef('/receipts/d.jpg')).toEqual({ bucket: B, object: 'receipts/d.jpg' });
    expect(parsePhotoRef('receipts/d.jpg?alt=media&token=SECRET')).toEqual({ bucket: B, object: 'receipts/d.jpg' });
    expect(parsePhotoRef(`gs://${B}/receipts/a.jpg`)).toEqual({ bucket: B, object: 'receipts/a.jpg' });
    expect(parsePhotoRef(`https://firebasestorage.googleapis.com/v0/b/${B}/o/receipts%2Fa%20b.jpg?alt=media&token=t`)).toEqual({ bucket: B, object: 'receipts/a b.jpg' });
    for (const bad of [
      'gs://other-bucket/receipts/a.jpg',
      'https://firebasestorage.googleapis.com/v0/b/other/o/x.jpg',
      'https://storage.googleapis.com/other/x.jpg',
      'https://example.com/x.jpg',
      'http://169.254.169.254/latest/meta-data',
      '//example.com/x.jpg',
      'file:///etc/passwd',
      'receipts/../secrets/k.json',
      'receipts//a.jpg',
      'receipts\\a.jpg',
      '  ',
    ]) expect(parsePhotoRef(bad), bad).toBeNull();
  });

  it('a 403 (no Storage Object Viewer yet) is "unavailable" and a 404 is "missing"; nothing throws', async () => {
    expect(classifyStorageFailure({ code: 403 })).toBe('unavailable');
    expect(classifyStorageFailure({ code: 404 })).toBe('missing');
    expect(classifyStorageFailure(new Error('network'))).toBe('unavailable');
    const reader = (err: unknown) =>
      readerOver(() => ({
        file: () => ({
          download: async (): Promise<[Buffer]> => {
            throw err;
          },
        }),
      }));
    expect(await reader({ code: 403 }).read('receipts/x.jpg')).toEqual({ ok: false, why: 'unavailable' });
    expect(await reader({ code: 404 }).read('receipts/x.jpg')).toEqual({ ok: false, why: 'missing' });
    expect(await reader({ code: 403 }).read('https://example.com/x.jpg')).toEqual({ ok: false, why: 'missing' });
  });

  it('a readable file returns its bytes, asked only by download()', async () => {
    const asked: string[] = [];
    const reader = readerOver((bucket) => ({
      file: (o) => ({
        download: async (): Promise<[Buffer]> => {
          asked.push(`${bucket}/${o}`);
          return [Buffer.from([1, 2, 3])];
        },
      }),
    }));
    expect(await reader.read('p/q.jpg')).toEqual({ ok: true, bytes: new Uint8Array([1, 2, 3]) });
    expect(asked).toEqual([`${V1_ERP_BUCKET}/p/q.jpg`]);
  });

  it('a file over 15 MB is refused from its METADATA: it is never downloaded, let alone decoded; and a bigger-than-cap read from an injected reader is refused before any decode', async () => {
    let downloaded = 0;
    const reader = readerOver(() => ({
      file: () => ({
        getMetadata: async (): Promise<[{ size: string }]> => [{ size: String(16 * 1024 * 1024) }],
        download: async (): Promise<[Buffer]> => {
          downloaded += 1;
          return [Buffer.from([1])];
        },
      }),
    }));
    expect(await reader.read('p/big.jpg')).toEqual({ ok: false, why: 'too_large', bytes: 16 * 1024 * 1024 });
    expect(downloaded).toBe(0);
    expect(await preparePhoto(reader, 'p/big.jpg')).toMatchObject({ state: 'too_large', megabytes: '16.0' });
    const huge: V1PhotoReader = { read: async () => ({ ok: true, bytes: new Uint8Array(MAX_V1_PHOTO_BYTES + 1) }) };
    expect(await preparePhoto(huge, 'x')).toMatchObject({ state: 'too_large' });
  });

  it('the receipt-date type proof: text, a timestamp and an empty collection pass; a number or a mix is refused in a plain sentence; a reader that cannot sample passes', async () => {
    const lister = (t: 'string' | 'timestamp' | 'number' | 'other' | 'empty') => ({ list: async () => [], sampleFieldType: async () => t });
    expect(await receiptDateTypeProblem(lister('string'), 'V1')).toBeNull();
    expect(await receiptDateTypeProblem(lister('empty'), 'V1')).toBeNull();
    expect(await receiptDateTypeProblem({ list: async () => [] }, 'V1')).toMatch(/cannot check how the invoice date is stored/);
    // T-777 WO-28: invoice dates are timestamps and are listed by time; a field listed as text still refuses one.
    expect(await receiptDateTypeProblem({ ...lister('timestamp'), listByTime: async () => [] }, 'V1')).toBeNull();
    expect(await receiptDateTypeProblem(lister('timestamp'), 'V1')).toMatch(/cannot list supplier invoices by time.*not read/);
    expect(await dateTypeProblem(lister('timestamp'), 'p', 'dayKey', 'expense', 'expenses')).toMatch(/timestamp, not as text.*not read/);
    expect(await receiptDateTypeProblem(lister('number'), 'V1')).toMatch(/number, not as text/);
    expect(await receiptDateTypeProblem(lister('other'), 'V1')).toMatch(/not text/);
  });

  it('only the PATH of a v1 photo reference is kept: a query string and a fragment (a download token) are cut', () => {
    expect(photoPathOnly('https://x/o/a.jpg?alt=media&token=SECRET')).toBe('https://x/o/a.jpg');
    expect(photoPathOnly('receipts/a.jpg#frag')).toBe('receipts/a.jpg');
    expect(photoPathOnly('receipts/a.jpg')).toBe('receipts/a.jpg');
    expect(photoPathOnly(null)).toBeNull();
  });

  it('classifyReceipt: two photo fields with values, or a VAT amount with no VAT type, are problems (never a silent drop); one photo field and a typed VAT are not', () => {
    expect(classifyReceipt({ receiptPhotoUrl: 'a.jpg', photoUrl: 'b.jpg' }).problems[0]).toMatch(/two photo fields \(photoUrl, receiptPhotoUrl\)/);
    expect(classifyReceipt({ receiptPhotoUrl: 'a.jpg', photoUrl: '' }).problems).toEqual([]);
    expect(classifyReceipt({ vatAmount: 12.5 }).problems[0]).toMatch(/VAT amount with no VAT type/);
    expect(classifyReceipt({ vatAmount: 12.5, vatType: 'vatable' }).problems).toEqual([]);
    expect(classifyReceipt({ vatAmount: 0 }).problems).toEqual([]);
  });
});
