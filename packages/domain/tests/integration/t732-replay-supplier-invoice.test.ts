/**
 * T-732 R1b S1 (BUILDER) - the supplier_invoice replay kind against real Postgres (TEST_DATABASE_URL). docs/tasks/732-replay-r1b-expenses-and-supplier-money.md.
 * The v1 reader and the v1 photo reader are injected: nothing here touches Firestore or Storage.
 *
 * Every leg names the mutant it kills:
 *  A lands ........... mutant: lands verified (a replay self-verify path), receipt photo not stored / not linked, v1 provenance not kept, duplicate warning dropped
 *  B photos .......... mutant: a missing/dead/wrong-type photo refuses the invoice (or lands a link to nothing), an oversize image stored over 1 MB, an unshrinkable one lands, the gap row lost
 *  C refusals ........ mutant: voided lands, red instead of grey on the match, unlinked / inactive supplier lands, VAT on a non-VAT supplier lands, unknown field dropped silently
 *  D idempotency ..... mutant: a re-run lands a second invoice, a changed v1 document re-lands instead of turning red
 *  E wipe ............ mutant: a wipe voids an invoice a person made, the link kept, a refused record leaves a row behind
 *  F match ........... mutant: v2 totals count voided invoices, the noPhoto flag lost, the preflight green on a closed month
 */
import postgres from 'postgres';
import jpeg from 'jpeg-js';
import { afterAll, describe, expect, it } from 'vitest';

import { closeDb, withOrgPrincipal } from '@shareat/db';
import { seedChartOfAccounts } from '../../../db/seed/chart-of-accounts';
import { livePorts, loadGaps, loadMatch, loadPreflight, replayRun, wipeReplay, type V1Doc, type V1PhotoReader } from '../../src/replay';
import { uniqueStamp36 } from '../../../../tests/helpers/unique-id';

const sql = postgres(process.env.TEST_DATABASE_URL!, { max: 4 });
afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

let seq = 0;
const uid = (h: string) => `${h}-${uniqueStamp36()}${++seq}`;

async function world() {
  const code = uid('t732');
  const [o] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
  const orgId = o!.id;
  await seedChartOfAccounts(sql, orgId);
  await sql`insert into fiscal_periods (org_id, starts_on, ends_on, status) values (${orgId}, '2026-12-01', '2026-12-31', 'open')`;
  const [s] = await sql<{ id: string }[]>`insert into stores (org_id, code, name, opening_date) values (${orgId}, ${uid('S')}, 'Lipa', '2020-01-01') returning id`;
  const storeId = s!.id;
  const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, 'Alice Admin') returning id`;
  const adminId = p!.id;
  await sql`insert into person_roles (person_id, org_id, role) values (${adminId}, ${orgId}, 'admin')`;
  await sql`insert into person_store_scope (person_id, store_id, source) values (${adminId}, ${storeId}, 'manual')`;
  const [ch] = await sql<{ id: string }[]>`insert into sales_channels (org_id, store_id, name, is_remitted_daily) values (${orgId}, ${storeId}, 'Walk-in', true) returning id`;
  await sql`update pos_v1_store_links set v1_erp_store_id = null where v1_erp_store_id = 'V1LIPA'`;
  await sql`
    insert into pos_v1_store_links (org_id, store_id, pos_store_id, pos_store_name, sales_channel_id, pos_tax_type, v1_erp_store_id, created_by)
    values (${orgId}, ${storeId}, ${uid('pos')}, 'POS store', ${ch!.id}, 'vat_inclusive', 'V1LIPA', ${adminId})`;
  const supplier = async (name: string, over: { status?: string; vat?: string | null } = {}) => {
    const [r] = await sql<{ id: string }[]>`
      insert into suppliers (org_id, name, status, vat_status, created_by) values (${orgId}, ${name}, ${over.status ?? 'active'}, ${over.vat ?? null}, ${adminId}) returning id`;
    return r!.id;
  };
  const link = (v1Id: string, v2Id: string) =>
    sql`insert into v1_master_links (org_id, entity, v1_store_id, v1_id, v2_id, created_by) values (${orgId}, 'supplier', '', ${v1Id}, ${v2Id}, ${adminId})`;
  const supA = await supplier('Meat Co');
  await link('SUP-A', supA);
  return { orgId, storeId, adminId, supplier, link, supA };
}
type World = Awaited<ReturnType<typeof world>>;

const doc = (id: string, data: Record<string, unknown>): V1Doc => ({ path: `stores/V1LIPA/receipts/${id}`, data });
const base = (over: Record<string, unknown> = {}) => ({ supplierId: 'SUP-A', receiptNo: 'INV-1', receiptDate: '2026-12-05', totalAmount: 1234.5, status: 'pending', ...over });
const lister = (docs: V1Doc[]) => ({
  list: async () => [],
  sampleFieldType: async () => 'string' as const,
  listByField: async (_p: string, field: string, from: string, to: string) => docs.filter((d) => String(d.data[field]) >= from && String(d.data[field]) <= to),
});
const input = (w: World, kinds = ['supplier_invoice']) => ({ orgId: w.orgId, operatorId: w.adminId, kinds, from: '2026-12-01', to: '2026-12-31' });
const portsOf = (docs: V1Doc[], photos?: V1PhotoReader) => livePorts({ lister: lister(docs), lastDay: async () => null, ctx: photos ? { photos } : {} });
const admin = (w: World) => ({ orgId: w.orgId, personId: w.adminId });
const matchOf = (w: World) => withOrgPrincipal(w.orgId, (tx) => loadMatch(tx, admin(w), { from: '2026-12-01', to: '2026-12-31', kinds: ['supplier_invoice'] }));
const linkOf = async (w: World, id: string) =>
  (await sql<{ state: string; reason: string | null; v2_id: string | null; v1_checks: Record<string, unknown> | null }[]>`
    select state, reason, v2_id, v1_checks from v1_replay_links where org_id = ${w.orgId} and kind = 'supplier_invoice' and v1_path = ${`stores/V1LIPA/receipts/${id}`}`)[0];
const invoiceOf = async (id: string) =>
  (await sql<{ status: string; receipt_file_id: string | null; total_amount: string; invoice_no: string | null; created_by: string; due_date: string | null; vat_type: string | null }[]>`
    select status, receipt_file_id, total_amount::text, invoice_no, created_by, due_date::text, vat_type from supplier_invoices where id = ${id}`)[0]!;

function noisyJpeg(w: number, h: number, quality: number): Uint8Array {
  const data = Buffer.alloc(w * h * 4);
  let x = 99;
  for (let i = 0; i < data.length; i++) {
    x = (x * 1103515245 + 12345) & 0x7fffffff;
    data[i] = i % 4 === 3 ? 255 : (x >> 8) & 255;
  }
  const out = jpeg.encode({ width: w, height: h, data }, quality).data;
  return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
}
const photoReader = (files: Record<string, Uint8Array | 'dead'>): V1PhotoReader => ({
  read: async (ref) => {
    const f = files[ref];
    if (f === undefined) return { ok: false, why: 'missing' };
    return f === 'dead' ? { ok: false, why: 'dead' } : { ok: true, bytes: f };
  },
});

describe('T-732 A the invoice lands pending, with its photo copied through the broker', () => {
  it('lands a pending invoice with the figures, the file linked, the v1 provenance in the audit row, and the cell green', async () => {
    const w = await world();
    const small = noisyJpeg(40, 40, 80);
    const d = doc('r1', base({ receiptPhotoUrl: 'gs://v1/r1.jpg', dueDate: '2026-12-20', verifiedByUid: 'u7', verifiedAt: 1765000000000, createdByName: 'Ana', vatRate: 12, recordedAmount: 0 }));
    const r = await replayRun(input(w), portsOf([d], photoReader({ 'gs://v1/r1.jpg': small })));
    expect(r.counts).toMatchObject({ seen: 1, landed: 1, refused: 0, errors: 0 });
    const link = await linkOf(w, 'r1');
    expect(link!.state).toBe('landed');
    const inv = await invoiceOf(link!.v2_id!);
    expect(inv).toMatchObject({ status: 'pending', total_amount: '1234.50', invoice_no: 'INV-1', created_by: expect.any(String), due_date: '2026-12-20' });
    expect(inv.created_by).not.toBe(w.adminId); // made by the replay actor
    expect(inv.receipt_file_id).not.toBeNull();
    const [file] = await sql<{ purpose: string; store_id: string; byte_size: number; uploaded_by: string }[]>`select purpose, store_id, byte_size, uploaded_by from stored_files where id = ${inv.receipt_file_id}`;
    expect(file).toMatchObject({ purpose: 'receipt_photo', store_id: w.storeId });
    expect(file!.uploaded_by).toBe(inv.created_by);
    expect(link!.v1_checks).toMatchObject({ photo: { state: 'stored', ref: 'gs://v1/r1.jpg', v1Bytes: small.length } });
    const [audit] = await sql<{ after: { v1Kept: Record<string, unknown>; verifiedInV1: boolean; v1Status: string } }[]>`select after from audit_log where org_id = ${w.orgId} and action = 'replay.supplier_invoice_landed'`;
    expect(audit!.after.v1Kept).toMatchObject({ verifiedByUid: 'u7', createdByName: 'Ana', vatRate: 12 });
    const m = await matchOf(w);
    expect(m).toHaveLength(1);
    expect(m[0]).toMatchObject({ kind: 'supplier_invoice', state: 'green', v1Count: 1, v2Count: 1, v1Amount: '1234.50', v2Amount: '1234.50', flags: [] });
  });

  it('a receipt v1 shows VERIFIED still lands PENDING (no replay self-verify path), with the v1 status kept on the link', async () => {
    const w = await world();
    const r = await replayRun(input(w), portsOf([doc('r2', base({ status: 'verified', verifiedByUid: 'u1' }))]));
    expect(r.counts.landed).toBe(1);
    const link = await linkOf(w, 'r2');
    expect((await invoiceOf(link!.v2_id!)).status).toBe('pending');
    expect(link!.v1_checks).toMatchObject({ v1Status: 'verified' });
    const [n] = await sql<{ n: number }[]>`select count(*)::int as n from audit_log where org_id = ${w.orgId} and action like '%verified_by_replay%'`;
    expect(n!.n).toBe(0);
  });

  it('a duplicate invoice number lands with its warning kept on the link, never a refusal; VAT and fees carry; the v1 cache fields are CHECKED, not refused', async () => {
    const w = await world();
    const sup = await w.supplier('VAT Seller', { vat: 'vat_registered' });
    await w.link('SUP-V', sup);
    const docs = [
      doc('d1', base({ receiptNo: 'DUP-9' })),
      doc('d2', base({ receiptNo: 'DUP-9', receiptDate: '2026-12-06', supplierId: 'SUP-V', vatType: 'vatable', vatAmount: 132.28, deliveryFee: 50, otherFees: 10, recordedAmount: 0, recordingStatus: 'none', unrecordedAmount: 1234.5 })),
    ];
    // Same supplier twice for the duplicate warning.
    docs.push(doc('d3', base({ receiptNo: 'DUP-9', receiptDate: '2026-12-07' })));
    const r = await replayRun(input(w), portsOf(docs));
    expect(r.counts).toMatchObject({ landed: 3, refused: 0, errors: 0 });
    const d3 = await linkOf(w, 'd3');
    expect(String(d3!.v1_checks!['duplicateWarning'])).toMatch(/DUP-9/);
    const d2 = await linkOf(w, 'd2');
    const inv = await invoiceOf(d2!.v2_id!);
    expect(inv.vat_type).toBe('vatable');
    const [fees] = await sql<{ delivery_fee: string; other_fees: string; vat_amount: string }[]>`select delivery_fee::text, other_fees::text, vat_amount::text from supplier_invoices where id = ${d2!.v2_id}`;
    expect(fees).toEqual({ delivery_fee: '50.00', other_fees: '10.00', vat_amount: '132.28' });
    expect(d2!.v1_checks).toMatchObject({ recordingStatus: 'none', unrecordedAmount: 1234.5 });
  });
});

describe('T-732 B the photo path', () => {
  it('no reader, a missing path, a dead path and a wrong type each land the invoice WITHOUT a file and flag why', async () => {
    const w = await world();
    const docs = [
      doc('p1', base({ receiptNo: 'N1', receiptPhotoUrl: 'gs://v1/a.jpg' })), // no reader at all
      doc('p2', base({ receiptNo: 'N2' })), // no photo in v1
      doc('p3', base({ receiptNo: 'N3', receiptPhotoUrl: 'gs://v1/dead.jpg' })),
      doc('p4', base({ receiptNo: 'N4', receiptPhotoUrl: 'gs://v1/text.jpg' })),
    ];
    await replayRun(input(w), portsOf([docs[0]!]));
    const reader = photoReader({ 'gs://v1/dead.jpg': 'dead', 'gs://v1/text.jpg': new TextEncoder().encode('not a photo at all') });
    const r = await replayRun(input(w), portsOf(docs.slice(1), reader));
    expect(r.counts).toMatchObject({ landed: 3, refused: 0, errors: 0 });
    const state = async (id: string) => {
      const l = await linkOf(w, id);
      expect((await invoiceOf(l!.v2_id!)).receipt_file_id).toBeNull();
      return (l!.v1_checks!['photo'] as { state: string }).state;
    };
    expect(await state('p1')).toBe('unavailable');
    expect(await state('p2')).toBe('missing');
    expect(await state('p3')).toBe('dead');
    expect(await state('p4')).toBe('type');
    const m = await matchOf(w);
    expect(m.reduce((n, x) => n + x.flags.length, 0)).toBeGreaterThan(0);
    expect(m[0]!.flags[0]).toMatch(/landed without photo/);
    expect(m[0]).toMatchObject({ state: 'green' });
  });

  it('an oversize JPEG is re-encoded under 1 MB and stored; the original is kept nowhere', async () => {
    const w = await world();
    const big = noisyJpeg(1800, 1400, 90);
    expect(big.length).toBeGreaterThan(1024 * 1024);
    const r = await replayRun(input(w), portsOf([doc('big', base({ receiptPhotoUrl: 'gs://v1/big.jpg' }))], photoReader({ 'gs://v1/big.jpg': big })));
    expect(r.counts).toMatchObject({ landed: 1, errors: 0 });
    const l = await linkOf(w, 'big');
    const inv = await invoiceOf(l!.v2_id!);
    const [file] = await sql<{ byte_size: number }[]>`select byte_size from stored_files where id = ${inv.receipt_file_id}`;
    expect(Number(file!.byte_size)).toBeLessThanOrEqual(1024 * 1024);
    expect((l!.v1_checks!['photo'] as { v1Bytes: number; v2Bytes: number }).v1Bytes).toBe(big.length);
    expect((l!.v1_checks!['photo'] as { v2Bytes: number }).v2Bytes).toBeLessThan(big.length);
  }, 180_000);

  it('a photo over the 15 MB cap is refused "photo too large" BEFORE any decode and leaves no invoice or file', async () => {
    const w = await world();
    const huge = noisyJpeg(2400, 1800, 100); // 16.9 MB
    expect(huge.length).toBeGreaterThan(15 * 1024 * 1024);
    const r = await replayRun(input(w), portsOf([doc('huge', base({ receiptPhotoUrl: 'gs://v1/huge.jpg' }))], photoReader({ 'gs://v1/huge.jpg': huge })));
    expect(r.counts).toMatchObject({ landed: 0, refused: 1, errors: 0 });
    expect((await linkOf(w, 'huge'))!.reason).toBe('photo too large to store (16.9 MB)');
    const [n] = await sql<{ n: number }[]>`select count(*)::int as n from supplier_invoices where org_id = ${w.orgId}`;
    expect(n!.n).toBe(0);
  }, 120_000);

  it('an oversize image that cannot be shrunk refuses "photo too large to store", leaves nothing, and is on the Gaps list', async () => {
    const w = await world();
    const png = new Uint8Array(1_500_000);
    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const r = await replayRun(input(w), portsOf([doc('png', base({ receiptPhotoUrl: 'gs://v1/x.png' }))], photoReader({ 'gs://v1/x.png': png })));
    expect(r.counts).toMatchObject({ landed: 0, refused: 1, errors: 0 });
    const l = await linkOf(w, 'png');
    expect(l).toMatchObject({ state: 'refused', reason: 'photo too large to store (1.4 MB)' });
    const [n] = await sql<{ n: number }[]>`select count(*)::int as n from supplier_invoices where org_id = ${w.orgId}`;
    expect(n!.n).toBe(0);
    const gaps = await withOrgPrincipal(w.orgId, (tx) => loadGaps(tx, admin(w), { from: '2026-12-01', to: '2026-12-31' }));
    expect(gaps).toEqual([expect.objectContaining({ field: 'photo (too large)', amount: '1.4 MB', businessDate: '2026-12-05' })]);
  });
});

describe('T-732 C refusals', () => {
  it('voided in v1 is refused as EXPECTED: grey (green cell, expected 1), never a v1 record of the cell', async () => {
    const w = await world();
    const r = await replayRun(input(w), portsOf([doc('v1', base({ status: 'voided', rejectionReason: 'wrong supplier' })), doc('ok', base({ receiptNo: 'OK-1' }))]));
    expect(r.counts).toMatchObject({ landed: 1, refused: 1 });
    expect((await linkOf(w, 'v1'))!.reason).toMatch(/^voided in v1 \(wrong supplier\)/);
    const m = await matchOf(w);
    expect(m[0]).toMatchObject({ state: 'green', v1Count: 1, v2Count: 1, refused: 0, expected: 1 });
  });

  it('an unlinked supplier, an inactive supplier, VAT on a non-VAT supplier and an unknown v1 field each refuse with a plain sentence and leave no invoice', async () => {
    const w = await world();
    const inactive = await w.supplier('Old Seller', { status: 'inactive' });
    await w.link('SUP-OLD', inactive);
    const nonVat = await w.supplier('Plain Seller', { vat: 'non_vat' });
    await w.link('SUP-NV', nonVat);
    const docs = [
      doc('u1', base({ supplierId: 'NOBODY', supplierName: 'Ghost Ltd' })),
      doc('u2', base({ supplierId: 'SUP-OLD', receiptNo: 'I2' })),
      doc('u3', base({ supplierId: 'SUP-NV', receiptNo: 'I3', vatType: 'vatable', vatAmount: 100 })),
      doc('u4', base({ receiptNo: 'I4', mysteryField: 'x' })),
      doc('u5', base({ receiptNo: 'I5', totalAmount: 0 })),
      doc('u6', base({ receiptNo: 'I6', receiptDate: '2026-12-31' })), // lands: control
    ];
    const r = await replayRun(input(w), portsOf(docs));
    expect(r.counts).toMatchObject({ landed: 1, refused: 5, errors: 0 });
    expect((await linkOf(w, 'u1'))!.reason).toBe('supplier Ghost Ltd is not linked to a v2 supplier');
    expect((await linkOf(w, 'u2'))!.reason).toMatch(/inactive|active/i);
    expect((await linkOf(w, 'u3'))!.reason).toMatch(/VAT/i);
    expect((await linkOf(w, 'u4'))!.reason).toBe('unknown v1 field mysteryField');
    expect((await linkOf(w, 'u5'))!.reason).toBe('total must be greater than zero');
    const [n] = await sql<{ n: number }[]>`select count(*)::int as n from supplier_invoices where org_id = ${w.orgId}`;
    expect(n!.n).toBe(1);
    const m = await matchOf(w);
    expect(m.find((x) => x.businessDate === '2026-12-05')!.state).toBe('red');
  });

  it('a date outside every open fiscal month refuses with the domain sentence (the replay actor has no period override) - and the preflight says so first', async () => {
    const w = await world();
    const pre = await withOrgPrincipal(w.orgId, (tx) => loadPreflight(tx, admin(w), { from: '2026-12-01', to: '2027-01-10', photosReadable: false }));
    expect(pre.find((i) => i.key === 'periods')).toMatchObject({ state: 'red' });
    expect(pre.find((i) => i.key === 'photos')).toMatchObject({ state: 'amber' });
    expect(pre.find((i) => i.key === 'suppliers')).toMatchObject({ state: 'green' });
    expect(pre.find((i) => i.key === 'verification')).toMatchObject({ state: 'green' });
    const ok = await withOrgPrincipal(w.orgId, (tx) => loadPreflight(tx, admin(w), { from: '2026-12-01', to: '2026-12-31', photosReadable: true, photoProbe: async () => ({ state: 'ok' as const }) }));
    expect(ok.filter((i) => i.key !== 'accounts' && i.key !== 'receiptDate').every((i) => i.state === 'green')).toBe(true); // S2: the money-account link item is amber in a world with no linked account
  });
});

describe('T-732 D idempotency', () => {
  it('a re-run lands nothing twice; a v1 document that changed since is "changed in v1" (red) and is not re-landed', async () => {
    const w = await world();
    const d = doc('i1', base());
    await replayRun(input(w), portsOf([d]));
    const again = await replayRun(input(w), portsOf([d]));
    expect(again.counts).toMatchObject({ landed: 0, alreadyLanded: 1 });
    const changed = doc('i1', base({ totalAmount: 9999 }));
    const third = await replayRun(input(w), portsOf([changed]));
    expect(third.counts).toMatchObject({ landed: 0, changedInV1: 1 });
    const [n] = await sql<{ n: number }[]>`select count(*)::int as n from supplier_invoices where org_id = ${w.orgId}`;
    expect(n!.n).toBe(1);
    const m = await matchOf(w);
    expect(m[0]!.state).toBe('red');
    expect(m[0]!.changed).toBe(1);
  });
});

describe('T-732 E wipe', () => {
  it('voids the invoice the replay made, clears the link, and replays again cleanly', async () => {
    const w = await world();
    const d = doc('w1', base());
    await replayRun(input(w), portsOf([d]));
    const l = await linkOf(w, 'w1');
    const wiped = await wipeReplay(input(w), portsOf([d]));
    expect(wiped.counts).toMatchObject({ wiped: 1, errors: 0 });
    expect((await invoiceOf(l!.v2_id!)).status).toBe('voided');
    expect(await linkOf(w, 'w1')).toBeUndefined();
    const m = await matchOf(w);
    expect(m).toHaveLength(0);
    const again = await replayRun(input(w), portsOf([d]));
    expect(again.counts.landed).toBe(1);
  });

  it('never voids an invoice a person made, even if a link points at it: it is left alone and the link kept', async () => {
    const w = await world();
    const [inv] = await sql<{ id: string }[]>`
      insert into supplier_invoices (org_id, store_id, supplier_id, invoice_date, total_amount, created_by)
      values (${w.orgId}, ${w.storeId}, ${w.supA}, '2026-12-05', '500.00', ${w.adminId}) returning id`;
    const [run] = await sql<{ id: string }[]>`
      insert into v1_replay_runs (org_id, started_by, kinds, store_ids, date_from, date_to, mode) values (${w.orgId}, ${w.adminId}, '{supplier_invoice}', '{}', '2026-12-01', '2026-12-31', 'replay') returning id`;
    await sql`
      insert into v1_replay_links (org_id, run_id, kind, store_id, business_date, v1_path, v1_hash, state, v2_table, v2_id, v1_amount)
      values (${w.orgId}, ${run!.id}, 'supplier_invoice', ${w.storeId}, '2026-12-05', 'stores/V1LIPA/receipts/person', 'h', 'landed', 'supplier_invoices', ${inv!.id}, '500.00')`;
    // The replay actor must exist first (a run creates it).
    const wiped = await wipeReplay(input(w), portsOf([]));
    expect(wiped.counts).toMatchObject({ wiped: 0, errors: 1 });
    expect(wiped.counts.errorNotes[0]).toMatch(/not created by the replay/);
    expect((await invoiceOf(inv!.id)).status).toBe('pending');
    expect(await linkOf(w, 'person')).toBeDefined();
  });

  it('wiping a refused record just forgets its link (nothing was made for it)', async () => {
    const w = await world();
    const d = doc('x1', base({ supplierId: 'NOBODY' }));
    await replayRun(input(w), portsOf([d]));
    expect((await linkOf(w, 'x1'))!.state).toBe('refused');
    const wiped = await wipeReplay(input(w), portsOf([d]));
    expect(wiped.counts.errors).toBe(0);
    expect(await linkOf(w, 'x1')).toBeUndefined();
  });
});

describe('T-732 F the v2 side of the match counts only live invoices', () => {
  it('a voided invoice drops out of the v2 totals, so a person voiding a replayed invoice shows as a difference', async () => {
    const w = await world();
    await replayRun(input(w), portsOf([doc('t1', base()), doc('t2', base({ receiptNo: 'T2', totalAmount: 100 }))]));
    const l = await linkOf(w, 't2');
    await sql`update supplier_invoices set status = 'voided', void_reason = 'test', voided_by = ${w.adminId}, voided_at = now() where id = ${l!.v2_id}`;
    const m = await matchOf(w);
    expect(m[0]).toMatchObject({ state: 'red', v1Count: 2, v2Count: 1, v1Amount: '1334.50', v2Amount: '1234.50', difference: '-100.00' });
  });
});
