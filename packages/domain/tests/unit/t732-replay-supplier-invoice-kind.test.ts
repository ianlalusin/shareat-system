import { readFileSync } from 'node:fs';
import jpeg from 'jpeg-js';
import { describe, expect, it } from 'vitest';
import { classifyReceipt, V1_RECEIPT_FIELDS, V1_RECEIPT_PHOTO_FIELDS } from '../../../etl/src/replay/v1-receipt-fields';
import { DEFAULT_REPLAY_KINDS, REPLAY_KINDS } from '../../src/replay/kinds';
import { supplierInvoiceKind } from '../../src/replay/supplier-invoice';
import { preparePhoto, shrinkJpegToFit, type V1PhotoReader } from '../../src/replay/photo';
import { buildMatchRows } from '../../src/replay/match-rows';
import { firstUncoveredDay } from '../../src/replay/preflight';
import { isExpectedRefusal } from '../../src/replay/constants';
import type { V1ReplayLinkRow } from '@shareat/db/schema';

/** T-732 R1b S1: the supplier_invoice kind's pure half - the field table, the photo path, the grey rule, the preflight maths, and what must never be true. */
const store = { storeId: 's1', name: 'Lipa', v1StoreId: 'V1S1' };
const doc = (data: Record<string, unknown>) => ({ path: 'stores/V1S1/receipts/r1', data });

function noisyJpeg(w: number, h: number, quality: number): Uint8Array {
  const data = Buffer.alloc(w * h * 4);
  let x = 12345;
  for (let i = 0; i < data.length; i++) {
    x = (x * 1103515245 + 12345) & 0x7fffffff;
    data[i] = i % 4 === 3 ? 255 : (x >> 8) & 255;
  }
  const out = jpeg.encode({ width: w, height: h, data }, quality).data;
  return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
}

describe('T-732 supplier_invoice: the field table is total', () => {
  it('classifies every listed field, sorts check and kept fields, and reports an unknown field by name', () => {
    const v = classifyReceipt({ supplierId: 'S', receiptNo: '1', receiptDate: '2026-12-01', totalAmount: 10, recordedAmount: 4, recordingStatus: 'partial', verifiedByUid: 'u1', brandNewField: 'x', status: 'verified' });
    expect(v.unknown).toEqual(['brandNewField']);
    expect(v.checks).toEqual({ recordedAmount: 4, recordingStatus: 'partial' });
    expect(v.kept).toEqual({ verifiedByUid: 'u1' });
    expect(v.status).toBe('verified');
    expect(v.voided).toBe(false);
  });

  it('a field with no value is never a problem, even an unknown one', () => {
    const v = classifyReceipt({ supplierId: 'S', mystery: null, other: 0, more: '', list: [], obj: { a: null } });
    expect(v.unknown).toEqual([]);
  });

  it('a prototype-ish name is unknown, not a rule', () => {
    expect(classifyReceipt({ constructor: 'x', toString: 'y' }).unknown).toEqual(['constructor', 'toString']);
  });

  it('every photo field is a table row, and the first one with a text value is the photo reference', () => {
    for (const f of V1_RECEIPT_PHOTO_FIELDS) expect(V1_RECEIPT_FIELDS[f]?.disposition).toBe('own');
    expect(classifyReceipt({ receiptPhotoUrl: '', photoUrl: ' gs://b/p.jpg ' }).photoRef).toBe('gs://b/p.jpg');
    expect(classifyReceipt({ supplierId: 'S' }).photoRef).toBeNull();
  });

  it('a voided receipt is flagged with its reason', () => {
    const v = classifyReceipt({ status: 'voided', rejectionReason: ' duplicate ' });
    expect(v).toMatchObject({ voided: true, voidReason: 'duplicate' });
  });

  it('the guessed v1 names sit in the one table, marked for the S0 census', () => {
    const src = readFileSync(new URL('../../../etl/src/replay/v1-receipt-fields.ts', import.meta.url), 'utf8');
    expect(src).toContain('TO CONFIRM by S0 census');
  });
});

describe('T-732 supplier_invoice: reading v1', () => {
  it('lists receipts by their receiptDate field, read-only, in the store collection', async () => {
    const calls: unknown[][] = [];
    const lister = { list: async () => [], sampleFieldType: async () => 'string' as const, listByField: async (...a: unknown[]) => (calls.push(a), [doc({ receiptDate: '2026-12-02' })]) };
    const out = await supplierInvoiceKind.listV1(lister as never, store, '2026-12-01', '2026-12-31');
    expect(out).toHaveLength(1);
    expect(calls).toEqual([['stores/V1S1/receipts', 'receiptDate', '2026-12-01', '2026-12-31']]);
  });

  it('says so plainly when the reader cannot list by field', () => {
    expect(() => supplierInvoiceKind.listV1({ list: async () => [] }, store, '2026-12-01', '2026-12-31')).toThrow(/by a field/);
  });

  it('the date is normalised (compact form too); the amount is the legacy-float rule; a voided receipt carries no v1 money', () => {
    expect(supplierInvoiceKind.v1BusinessDate(doc({ receiptDate: '20261203' }))).toBe('2026-12-03');
    expect(supplierInvoiceKind.v1BusinessDate(doc({ receiptDate: ' 2026-12-03 ' }))).toBe('2026-12-03');
    expect(supplierInvoiceKind.v1Amount(doc({ totalAmount: 81912.31999999999 }))).toBe('81912.32');
    expect(supplierInvoiceKind.v1Amount(doc({ totalAmount: 100, status: 'voided' }))).toBeNull();
    expect(supplierInvoiceKind.v1Amount(doc({}))).toBeNull();
  });

  it('is registered after sales_day and before the handovers (order 65, T-777 WO-30), and is NOT a default kind', () => {
    expect(REPLAY_KINDS['supplier_invoice']).toBe(supplierInvoiceKind);
    expect(supplierInvoiceKind.order).toBe(30);
    expect(supplierInvoiceKind.order).toBeGreaterThan(REPLAY_KINDS['sales_day']!.order);
    expect(REPLAY_KINDS['remittance']!.order).toBe(65);
    expect(REPLAY_KINDS['cash_transfer']!.order).toBe(70);
    expect(DEFAULT_REPLAY_KINDS).toEqual(['sales_day']);
  });

  it('the ERP button takes the default kinds only (supplier invoices are an explicit choice)', () => {
    expect(readFileSync(new URL('../../../../apps/erp/src/app/replay/actions.ts', import.meta.url), 'utf8')).toContain("mode === 'replay' ? [...DEFAULT_REPLAY_KINDS]");
  });
});

describe('T-732 refusals that need no database', () => {
  const land = (data: Record<string, unknown>) => supplierInvoiceKind.land({} as never, { personId: 'p', orgId: 'o' }, store, doc(data), {});
  it('voided in v1 is the expected sentence', async () => {
    const out = await land({ status: 'voided', rejectionReason: 'dup' });
    expect(out).toEqual({ refused: expect.stringMatching(/^voided in v1 \(dup\)/) });
    expect(isExpectedRefusal((out as { refused: string }).refused)).toBe(true);
  });
  it('an unknown field refuses by name, before anything is read', async () => {
    expect(await land({ receiptDate: '2026-12-01', totalAmount: 5, zzz: 1 })).toEqual({ refused: 'unknown v1 field zzz' });
  });
  it('an unknown v1 status refuses', async () => {
    expect(await land({ status: 'rejected', receiptDate: '2026-12-01' })).toEqual({ refused: 'unknown v1 status "rejected"' });
  });
  it('a date that is not real, and a total that is not above zero, refuse with the spec sentences', async () => {
    expect(await land({ receiptDate: '2026-02-30', totalAmount: 5 })).toEqual({ refused: 'date is not a real date' });
    expect(await land({ receiptDate: '2026-12-01', totalAmount: 0 })).toEqual({ refused: 'total must be greater than zero' });
    expect(await land({ receiptDate: '2026-12-01' })).toEqual({ refused: 'total must be greater than zero' });
  });
  it('an expected-refusal check never matches an ordinary refusal', () => {
    expect(isExpectedRefusal('unknown v1 field x')).toBe(false);
    expect(isExpectedRefusal(null)).toBe(false);
    expect(isExpectedRefusal('re-made by a v2 job')).toBe(true);
  });
});

describe('T-732 the photo path', () => {
  const reader = (r: Awaited<ReturnType<V1PhotoReader['read']>> | 'throw'): V1PhotoReader => ({ read: async () => (r === 'throw' ? Promise.reject(new Error('boom')) : r) });
  it('no reference, no reader, a dead path and a throwing reader are named outcomes, never a throw', async () => {
    expect(await preparePhoto(undefined, null)).toEqual({ state: 'none' });
    expect(await preparePhoto(undefined, 'gs://x')).toEqual({ state: 'unavailable' });
    expect(await preparePhoto(reader({ ok: false, why: 'dead' }), 'gs://x')).toEqual({ state: 'dead' });
    expect(await preparePhoto(reader({ ok: false, why: 'missing' }), 'gs://x')).toEqual({ state: 'none' });
    expect(await preparePhoto(reader('throw'), 'gs://x')).toEqual({ state: 'dead' });
    expect(await preparePhoto(reader({ ok: true, bytes: new Uint8Array() }), 'gs://x')).toEqual({ state: 'dead' });
  });
  it('the first bytes decide the type, not the name: a text file is refused as the wrong type', async () => {
    expect(await preparePhoto(reader({ ok: true, bytes: new TextEncoder().encode('hello world, not a photo') }), 'gs://x/a.jpg')).toEqual({ state: 'type' });
  });
  it('a small JPEG is passed through untouched with its size', async () => {
    const bytes = noisyJpeg(32, 32, 80);
    const out = await preparePhoto(reader({ ok: true, bytes }), 'gs://x');
    expect(out).toMatchObject({ state: 'stored', contentType: 'image/jpeg', originalBytes: bytes.length });
    expect(out.state === 'stored' && out.bytes).toBe(bytes);
  });
  it('an oversize JPEG is shrunk under 1 MB and is still a decodable JPEG', async () => {
    const big = noisyJpeg(1800, 1400, 90);
    expect(big.length).toBeGreaterThan(1024 * 1024);
    const out = await preparePhoto(reader({ ok: true, bytes: big }), 'gs://x');
    expect(out.state).toBe('stored');
    if (out.state !== 'stored') return;
    expect(out.bytes.length).toBeLessThanOrEqual(1024 * 1024);
    expect(out.originalBytes).toBe(big.length);
    const back = jpeg.decode(Buffer.from(out.bytes), { useTArray: true });
    expect(back.width).toBeGreaterThan(100);
  }, 120_000);
  it('an oversize PNG cannot be shrunk by the server and is "too large"; a PDF keeps its own 8 MB cap', async () => {
    const png = new Uint8Array(1_500_000);
    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(await preparePhoto(reader({ ok: true, bytes: png }), 'gs://x')).toEqual({ state: 'too_large', megabytes: '1.4' });
    const smallPdf = new Uint8Array(2_000_000);
    smallPdf.set(new TextEncoder().encode('%PDF-1.4'));
    expect((await preparePhoto(reader({ ok: true, bytes: smallPdf }), 'gs://x')).state).toBe('stored');
    const bigPdf = new Uint8Array(9_000_000);
    bigPdf.set(new TextEncoder().encode('%PDF-1.4'));
    expect((await preparePhoto(reader({ ok: true, bytes: bigPdf }), 'gs://x')).state).toBe('too_large');
  });
  it('shrinkJpegToFit gives up on bytes that are not a JPEG', () => {
    expect(shrinkJpegToFit(new Uint8Array([1, 2, 3]))).toBeNull();
  });
  it('a rotated (EXIF 6) photo comes out upright: a landscape frame becomes portrait', () => {
    const src = noisyJpeg(64, 32, 90);
    // A minimal APP1 Exif block (big-endian TIFF, one IFD entry: Orientation = 6) right after SOI.
    const exif = Uint8Array.from([0xff, 0xe1, 0x00, 0x22, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00, 0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08, 0x00, 0x01, 0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, 0x06, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
    const withExif = new Uint8Array(src.length + exif.length);
    withExif.set(src.subarray(0, 2));
    withExif.set(exif, 2);
    withExif.set(src.subarray(2), 2 + exif.length);
    const out = shrinkJpegToFit(withExif, 10_000_000);
    expect(out).not.toBeNull();
    const back = jpeg.decode(Buffer.from(out!), { useTArray: true });
    expect([back.width, back.height]).toEqual([32, 64]);
  });
});

describe('T-732 the match: grey expected refusals and photo flags', () => {
  const link = (over: Partial<V1ReplayLinkRow>): V1ReplayLinkRow =>
    ({ id: 'l', orgId: 'o', runId: 'r', kind: 'supplier_invoice', storeId: 's1', businessDate: '2026-12-01', v1Path: 'p', v1Hash: 'h', state: 'landed', v2Table: 'supplier_invoices', v2Id: 'x', reason: null, v1Amount: '100.00', v1Checks: null, createdAt: new Date(), ...over }) as V1ReplayLinkRow;
  const names = new Map([['s1', 'Lipa']]);
  const built = new Set(['supplier_invoice', 'sales_day']);

  it('a voided-in-v1 refusal is counted as expected and never makes the cell red or counts as a v1 record', () => {
    const rows = buildMatchRows({
      links: [link({}), link({ v1Path: 'q', state: 'refused', reason: 'voided in v1 (dup): v2 keeps no live invoice for it', v1Amount: '50.00', v2Table: null, v2Id: null })],
      v2: [{ kind: 'supplier_invoice', storeId: 's1', businessDate: '2026-12-01', count: 1, amount: '100.00' }],
      storeNames: names,
      builtKinds: built,
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ state: 'green', v1Count: 1, v2Count: 1, refused: 0, expected: 1 });
  });

  it('an ordinary refusal is still red', () => {
    const rows = buildMatchRows({
      links: [link({ state: 'refused', reason: 'supplier X is not linked to a v2 supplier', v2Table: null, v2Id: null })],
      v2: [],
      storeNames: names,
      builtKinds: built,
    });
    expect(rows[0]).toMatchObject({ state: 'red', refused: 1, expected: 0 });
  });

  it('a voided day of the OLD sales_day kind stays a red refusal (the grey rule is for the money kinds only)', () => {
    const rows = buildMatchRows({
      links: [link({ kind: 'sales_day', state: 'refused', reason: 'voided in v1: v2 keeps no day for a voided date', v2Table: null, v2Id: null })],
      v2: [],
      storeNames: names,
      builtKinds: built,
    });
    expect(rows[0]).toMatchObject({ state: 'red', refused: 1, expected: 0 });
  });

  it('landed without a photo is a flag, not a colour', () => {
    const rows = buildMatchRows({
      links: [link({})],
      v2: [{ kind: 'supplier_invoice', storeId: 's1', businessDate: '2026-12-01', count: 1, amount: '100.00', extra: { noPhoto: '1', verified: '0', pending: '1' } }],
      storeNames: names,
      builtKinds: built,
    });
    expect(rows[0]).toMatchObject({ state: 'green', flags: ['1 landed without photo'] });
  });
});

describe('T-732 the preflight maths', () => {
  const p = (startsOn: string, endsOn: string, status = 'open') => ({ startsOn, endsOn, status });
  it('finds the first day no open month covers, across month boundaries and closed months', () => {
    expect(firstUncoveredDay([p('2026-12-01', '2026-12-31')], '2026-12-05', '2026-12-20')).toBeNull();
    expect(firstUncoveredDay([p('2026-11-01', '2026-11-30'), p('2026-12-01', '2026-12-31')], '2026-11-20', '2026-12-10')).toBeNull();
    expect(firstUncoveredDay([p('2026-11-01', '2026-11-30', 'closed'), p('2026-12-01', '2026-12-31')], '2026-11-20', '2026-12-10')).toBe('2026-11-20');
    expect(firstUncoveredDay([p('2026-12-01', '2026-12-31')], '2026-12-20', '2027-01-05')).toBe('2027-01-01');
    expect(firstUncoveredDay([], '2026-12-01', '2026-12-01')).toBe('2026-12-01');
  });
});

describe('T-732 v1 is never written', () => {
  it('the new files and the new listers call only read operations on v1', () => {
    // (the one `.update(` that is allowed is the sha256 hash's own)
    const write = /(?<!createHash\('sha256'\))\.(set|update|delete|create|add|batch|runTransaction|recursiveDelete)\(/;
    for (const rel of ['../../src/replay/supplier-invoice.ts', '../../src/replay/photo.ts', '../../../etl/src/replay/v1-receipt-fields.ts']) {
      expect(readFileSync(new URL(rel, import.meta.url), 'utf8'), rel).not.toMatch(write);
    }
    const feed = readFileSync(new URL('../../src/pos/v1-erp-feed.ts', import.meta.url), 'utf8');
    const listers = feed.slice(feed.indexOf('export function liveV1ErpDocLister'));
    expect(listers).not.toMatch(write);
    expect(listers).toContain('.get()');
  });
});
