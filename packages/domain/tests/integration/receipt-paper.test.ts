import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
/**
 * "Open a receipt" on /pos/receipts: `receiptPaperOf` rebuilds the figures of a saved receipt (lines, discounts, tenders, change, diners, the VAT split) for the printed text.
 * Real Postgres on a scratch "_test" database; sales are made through the real domain (T-531 fixture). Each case names the mutant it kills.
 */
import { config } from 'dotenv';
import { afterAll, describe, expect, it } from 'vitest';

config({ path: '.env.local' });

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) {
  throw new Error(`Refusing to run against ${redactDbUrl(url)} - the database name must contain "_test".`);
}

import { RefusalError } from '@shareat/db';
import { maskIdNumber, receiptPaperForReview, receiptPaperOf, recordReceiptReprint } from '../../src/pos';
import { D1, asOrg, closeAll, manila, sell, sql, uuid, world } from './_fixtures/t531-day-close';

afterAll(closeAll);

describe('receiptPaperOf', () => {
  it('a senior bill comes back with its lines, discount, tender, diner and the SAME VAT split the tablet printed [kills: no discount rows, no VAT block, no diner]', async () => {
    const w = await world();
    const s = await sell(w, { at: manila(D1, '12:00'), items: [{ item: w.menu.pork, qty: 2 }], heads: 2, discounts: [{ lineIndex: 0, kind: 'senior', qty: 1, dinerNo: 1 }], pay: [{ tenderId: w.cash, amount: '500.00' }] });
    const p = await asOrg(w.orgId, (tx) => receiptPaperOf(tx, w.counter, { storeId: w.storeId, receiptId: s.receiptId }));
    expect(p.lines).toHaveLength(1);
    expect(p.lines[0]).toMatchObject({ name: 'Pork belly', qty: 2, gross: '500.00', net: '428.57' });
    expect(p.lines[0]!.discounts).toHaveLength(1);
    expect(p.lines[0]!.discounts[0]!.amount).toBe('71.43'); // 26.79 VAT removed + 44.64 (20%)
    expect(p.total).toBe('428.57');
    expect(p.tenders).toEqual([{ name: expect.any(String), amount: '500.00', reference: null, toCheck: false }]);
    expect(p.change).toBe('71.43');
    expect(p.diners).toHaveLength(1);
    expect(p.diners[0]!.dinerNo).toBe(1);
    expect(p.vat).not.toBeNull();
    expect(p.vat!.vatRemovedForScPwd).toBe('26.79');
    expect(p.vat!.scPwdDiscount).toBe('44.64');
    expect(p.receiptNo).toMatch(/-\d{2}-\d{6}$/);
    expect(p.cashierName).not.toBe('');
  });

  it('a receipt that is not at the store answers "gone", never another store\'s figures [kills: no store scope]', async () => {
    const w = await world();
    const err = await asOrg(w.orgId, (tx) => receiptPaperOf(tx, w.counter, { storeId: w.storeId, receiptId: uuid() })).then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(RefusalError);
  });

  it('a person at the store WITHOUT record_sale (kitchen only) is refused the paper and the reprint record [kills: no authorize(record_sale)]', async () => {
    const w = await world();
    const s = await sell(w, { at: manila(D1, '12:00'), items: [{ item: w.menu.pork, qty: 1 }], heads: 1, pay: [{ tenderId: w.cash, amount: '250.00' }] });
    const paper = await asOrg(w.orgId, (tx) => receiptPaperOf(tx, w.kitchen, { storeId: w.storeId, receiptId: s.receiptId })).then(() => 'read', () => 'refused');
    expect(paper).toBe('refused');
    const rec = await asOrg(w.orgId, (tx) => recordReceiptReprint(tx, w.kitchen, { storeId: w.storeId, receiptId: s.receiptId, copies: 1 })).then(() => 'written', () => 'refused');
    expect(rec).toBe('refused');
  });

  it('office read path: a verify_sales_day-only person reads the paper through receiptPaperForReview, is refused receiptPaperOf and the reprint record [kills: review path drops verify_sales_day; reprint widened]', async () => {
    const w = await world();
    const s = await sell(w, { at: manila(D1, '12:00'), items: [{ item: w.menu.pork, qty: 1 }], heads: 1, pay: [{ tenderId: w.cash, amount: '250.00' }] });
    await sql`insert into person_grants (person_id, grant_name, granted_by, grant_source, store_id) values (${w.kitchenId}, 'verify_sales_day', ${w.adminId}, 'grant', ${w.storeId})`;
    const paper = await asOrg(w.orgId, (tx) => receiptPaperForReview(tx, w.kitchen, { storeId: w.storeId, receiptId: s.receiptId }));
    expect(paper.total).toBe('250.00');
    const till = await asOrg(w.orgId, (tx) => receiptPaperOf(tx, w.kitchen, { storeId: w.storeId, receiptId: s.receiptId })).then(() => 'read', () => 'refused');
    expect(till).toBe('refused');
    const rec = await asOrg(w.orgId, (tx) => recordReceiptReprint(tx, w.kitchen, { storeId: w.storeId, receiptId: s.receiptId, copies: 1 })).then(() => 'written', () => 'refused');
    expect(rec).toBe('refused');
    const [reprints] = await sql<{ n: string }[]>`select count(*)::text as n from audit_log where org_id = ${w.orgId} and action = 'pos.receipt_reprinted'`;
    expect(reprints!.n).toBe('0');
  });

  it('office read path: a submit_sales_day-only person reads it too; a person with none of the three is refused [kills: review path open to anyone]', async () => {
    const w = await world();
    const s = await sell(w, { at: manila(D1, '12:00'), items: [{ item: w.menu.pork, qty: 1 }], heads: 1, pay: [{ tenderId: w.cash, amount: '250.00' }] });
    const none = await asOrg(w.orgId, (tx) => receiptPaperForReview(tx, w.kitchen, { storeId: w.storeId, receiptId: s.receiptId })).then(() => 'read', () => 'refused');
    expect(none).toBe('refused');
    await sql`insert into person_grants (person_id, grant_name, granted_by, grant_source, store_id) values (${w.kitchenId}, 'submit_sales_day', ${w.adminId}, 'grant', ${w.storeId})`;
    const sub = await asOrg(w.orgId, (tx) => receiptPaperForReview(tx, w.kitchen, { storeId: w.storeId, receiptId: s.receiptId })).then(() => 'read', () => 'refused');
    expect(sub).toBe('read');
  });

  it('office read path: the store scope still holds - a verifier of ANOTHER store is refused, and a record_sale person still reads [kills: no store scope on the review path]', async () => {
    const w = await world();
    const s = await sell(w, { at: manila(D1, '12:00'), items: [{ item: w.menu.pork, qty: 1 }], heads: 1, pay: [{ tenderId: w.cash, amount: '250.00' }] });
    const other = await asOrg(w.orgId, (tx) => receiptPaperForReview(tx, w.managerOther, { storeId: w.storeId, receiptId: s.receiptId })).then(() => 'read', () => 'refused');
    expect(other).toBe('refused');
    const till = await asOrg(w.orgId, (tx) => receiptPaperForReview(tx, w.counter, { storeId: w.storeId, receiptId: s.receiptId })).then(() => 'read', () => 'refused');
    expect(till).toBe('read');
  });

  it('a person of ANOTHER store is refused [kills: no store scope]', async () => {
    const w = await world();
    const s = await sell(w, { at: manila(D1, '12:00'), items: [{ item: w.menu.pork, qty: 1 }], heads: 1, pay: [{ tenderId: w.cash, amount: '250.00' }] });
    const r = await asOrg(w.orgId, (tx) => receiptPaperOf(tx, w.managerOther, { storeId: w.storeId, receiptId: s.receiptId })).then(() => 'read', () => 'refused');
    expect(r).toBe('refused');
  });

  it('a reprint writes ONE pos.receipt_reprinted audit row with the receipt id, number and copies [kills: no audit, wrong payload]', async () => {
    const w = await world();
    const s = await sell(w, { at: manila(D1, '12:00'), items: [{ item: w.menu.pork, qty: 1 }], heads: 1, pay: [{ tenderId: w.cash, amount: '250.00' }] });
    const out = await asOrg(w.orgId, (tx) => recordReceiptReprint(tx, w.counter, { storeId: w.storeId, receiptId: s.receiptId, copies: 1 }));
    const rows = await sql<{ actor_person_id: string; after: { receiptId: string; receiptNo: string; copies: number } }[]>`
      select actor_person_id, after from audit_log where org_id = ${w.orgId} and action = 'pos.receipt_reprinted' and entity_id = ${s.receiptId}`;
    expect(rows).toHaveLength(1);
    expect(rows[0]!.actor_person_id).toBe(w.counterId);
    expect(rows[0]!.after).toEqual({ receiptId: s.receiptId, receiptNo: out.receiptNo, copies: 1 });
  });

  it('maskIdNumber keeps only the last 4 characters [kills: full ID on screen]', () => {
    expect(maskIdNumber('OSCA-12345678')).toBe('••••5678');
    expect(maskIdNumber('')).toBe('');
  });
});
