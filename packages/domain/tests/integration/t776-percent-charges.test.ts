import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
/**
 * T-776 - a store charge can be a percent (migration 0359). docs/tasks/776-percent-charges.md. Real Postgres through the T-525 / T-531 fixtures.
 */
import { config } from 'dotenv';
import { afterAll, describe, expect, it } from 'vitest';

config({ path: '.env.local' });

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) {
  throw new Error(`Refusing to run against ${redactDbUrl(url)} - the database name must contain "_test".`);
}

import { AuthorizationError } from '@shareat/auth';
import { verifySalesDay } from '@shareat/domain';
import { pgMessageOf } from '@shareat/db/pg-error';
import { getSessionBill, listTodaysSalesReceipts, receiptPaperOf, recordRefund } from '../../src';
import { createChargeOption, setStoreCharge, updateChargeOption } from '../../src/pos/charge-options';
import { applyPosEvents } from '../../src/pos/inbox';
import { buildPosSnapshot } from '../../src/pos/snapshot';
import { D1, asOrg, close, closeAll, journalLines, manila, pinOf, sell, sql, uuid, world, type World } from './_fixtures/t531-day-close';
import { RATES, auditRows, ev, fixture, linesAddedPayload, nowIso, salePayload, signedIn, standOpenedPayload } from './_fixtures/t525-pos';

afterAll(closeAll);

const AT = manila(D1, '22:30');
type Fx = Awaited<ReturnType<typeof fixture>>;

const create = (f: Fx, actor: Fx['admin'], name: string, v: { amount?: string; percent?: string; perUnit?: boolean }) =>
  asOrg(f.orgId, (tx) => createChargeOption(tx, actor, { name, ...v, valueType: v.percent === undefined ? 'amount' : 'percent' }));
const change = (f: Fx, actor: Fx['admin'], id: string, v: Record<string, unknown>) => asOrg(f.orgId, (tx) => updateChargeOption(tx, actor, { chargeOptionId: id, ...v }));
/** A charge switched on at the store: the option id and the store row's id. */
async function on(f: Fx, name: string, v: { amount?: string; percent?: string }) {
  const { id } = await create(f, f.admin, name, v);
  await asOrg(f.orgId, (tx) => setStoreCharge(tx, f.admin, { storeId: f.storeId, chargeOptionId: id, on: true }));
  const [row] = await sql<{ id: string }[]>`select id from pos_charge_presets where charge_option_id = ${id} and store_id = ${f.storeId}`;
  return { optionId: id, presetId: row!.id };
}
const receiptCharges = (receiptId: string) =>
  sql<{ name: string; qty: number; unit_amount: string; amount: string; percent: string | null }[]>`
    select name, qty, unit_amount::text, amount::text, percent::text from pos_sales_receipt_charges where receipt_id = ${receiptId} order by charge_no`;
const messageOf = async (p: Promise<unknown>) => ((await p.then(() => null, (e: unknown) => e)) as { userMessage?: string } | null)?.userMessage;
const bill = (w: World, sessionId: string) => asOrg(w.orgId, (tx) => getSessionBill(tx, w.counter, { storeId: w.storeId, sessionId }, RATES));

/** 4 pork (1,000.00) with 10% off = 900.00; Service 10% (90.00), Levy 5% (45.00), Corkage 20.00: due 1,055.00. */
async function percentSale(w: World, afterLines?: (sessionId: string) => Promise<void>) {
  const service = await on(w, 'Service charge', { percent: '10' });
  const levy = await on(w, 'Levy', { percent: '5.00' });
  const s = await sell(w, {
    at: manila(D1, '19:00'), items: [{ item: w.menu.pork, qty: 4 }], expectTotal: '900.00',
    discounts: [{ lineIndex: 0, kind: 'preset', presetId: w.emp10, qty: 4 }],
    charges: [{ presetId: service.presetId }, { presetId: levy.presetId }, { name: 'Corkage', unitAmount: '20.00' }],
    pay: [{ tenderId: w.cash, amount: '1055.00' }],
    ...(afterLines ? { afterLines } : {}),
  });
  return { s, service };
}

describe('T-776 setup', () => {
  it('a percent charge mirrors to the store row and the snapshot; a change to pesos and back follows', async () => {
    const f = await fixture();
    const { optionId, presetId } = await on(f, 'Service charge', { percent: '10' });
    const row = async () => (await sql<{ value_type: string; amount: string; percent: string | null }[]>`select value_type, amount::text, percent::text from pos_charge_presets where id = ${presetId}`)[0]!;
    const snap = async () => (await asOrg(f.orgId, (tx) => buildPosSnapshot(tx, { pairing: { pairingId: f.pairingId, orgId: f.orgId, storeId: f.storeId } }, RATES))).body.chargePresets;
    expect(await row()).toEqual({ value_type: 'percent', amount: '0.00', percent: '10.00' });
    expect(await snap()).toEqual([{ id: presetId, name: 'Service charge', amount: '0.00', perUnit: false, percent: '10.00' }]);
    expect(await change(f, f.admin, optionId, { percent: '12.5' })).toMatchObject({ outcome: 'updated' });
    expect((await row()).percent).toBe('12.50');
    await change(f, f.admin, optionId, { valueType: 'amount', amount: '75' });
    expect(await row()).toEqual({ value_type: 'amount', amount: '75.00', percent: null });
    expect((await snap())[0]).not.toHaveProperty('percent');
    await change(f, f.admin, optionId, { valueType: 'percent', percent: '10' });
    expect(await row()).toEqual({ value_type: 'percent', amount: '0.00', percent: '10.00' });
    const [audit] = await auditRows(f, 'charge_option.created');
    expect(audit!.after).toMatchObject({ percent: '10.00' });
  });

  it('refusals in words: percent out of range, per unit, a percent griller', async () => {
    const f = await fixture();
    for (const percent of ['0', '100.01', '-1', 'abc', '1.005']) {
      expect(await messageOf(create(f, f.admin, 'Service', { percent }))).toBe('The charge "Service" needs a percent above 0 and at most 100, with at most two decimals.');
    }
    expect(await messageOf(create(f, f.admin, 'Service', { percent: '10', perUnit: true }))).toBe('A percent charge is taken once per bill.');
    const g = await create(f, f.admin, 'Griller', { amount: '150' });
    await change(f, f.admin, g.id, { amount: '150', isGriller: true });
    expect(await messageOf(change(f, f.admin, g.id, { valueType: 'percent', percent: '10' }))).toBe('The griller charge must be a peso amount, not a percent.');
    const s = await create(f, f.admin, 'Service', { percent: '10' });
    expect(await messageOf(change(f, f.admin, s.id, { isGriller: true, percent: '10' }))).toBe('The griller charge must be a peso amount, not a percent.');
  });

  it('a person without the setup right cannot create or change a percent charge', async () => {
    const f = await fixture();
    const { id } = await create(f, f.admin, 'Service', { percent: '10' });
    for (const who of [f.manager, f.counter]) {
      await expect(create(f, who, 'Sneaky', { percent: '5' })).rejects.toBeInstanceOf(AuthorizationError);
      await expect(change(f, who, id, { percent: '1' })).rejects.toBeInstanceOf(AuthorizationError);
    }
    expect((await sql<{ percent: string }[]>`select percent::text from charge_options where id = ${id}`)[0]!.percent).toBe('10.00');
  });

  it('the database refuses a row that is neither a plain amount nor a plain percent', async () => {
    const f = await fixture();
    const bad = (amount: string, valueType: string, percent: string | null, perUnit = false, griller = false) =>
      sql`insert into charge_options (org_id, name, amount, value_type, percent, per_unit, is_griller) values (${f.orgId}, ${uuid()}, ${amount}, ${valueType}, ${percent}, ${perUnit}, ${griller})`
        .then(() => null, (e: unknown) => pgMessageOf(e));
    expect(await bad('0', 'amount', null)).toContain('charge_options_amount_check');
    expect(await bad('10', 'amount', '10')).toContain('charge_options_amount_check');
    expect(await bad('0', 'percent', null)).toContain('charge_options_amount_check');
    expect(await bad('5', 'percent', '10')).toContain('charge_options_amount_check');
    expect(await bad('0', 'percent', '0')).toContain('charge_options_amount_check');
    expect(await bad('0', 'percent', '100.01')).toContain('charge_options_amount_check');
    expect(await bad('0', 'percent', 'NaN')).toContain('charge_options_');
    expect(await bad('0', 'percent', '10', true)).toContain('charge_options_amount_check');
    expect(await bad('0', 'percent', '10', false, true)).toContain('charge_options_griller_amount_check');
    expect(await bad('5', 'other', null)).toContain('charge_options_');
    expect(await bad('0', 'percent', '100')).toBeNull();
  });
});

describe('T-776 on a bill', () => {
  it('the open bill, the receipt, the reprint and the receipts list; a preset changed after it was added leaves the bill alone', async () => {
    const w = await world();
    let open: Awaited<ReturnType<typeof bill>> | undefined;
    const { s } = await percentSale(w, async (sessionId) => {
      const [o] = await sql<{ id: string }[]>`select id from charge_options where org_id = ${w.orgId} and name = 'Service charge'`;
      await change(w, w.admin, o!.id, { percent: '50' });
      open = await bill(w, sessionId);
    });
    expect(open!.pricing.total).toBe('900.00');
    expect(open!.pricing.charges.map((c) => c.amount)).toEqual(['90.00', '45.00', '20.00']);
    expect(open!.pricing.amountDue).toBe('1055.00');
    expect(open!.charges.map((c) => c.percent)).toEqual(['10.00', '5.00', undefined]);
    expect(s).toMatchObject({ total: '900.00', chargeTotal: '155.00' });
    expect(await receiptCharges(s.receiptId)).toEqual([
      { name: 'Service charge', qty: 1, unit_amount: '90.00', amount: '90.00', percent: '10.00' },
      { name: 'Levy', qty: 1, unit_amount: '45.00', amount: '45.00', percent: '5.00' },
      { name: 'Corkage', qty: 1, unit_amount: '20.00', amount: '20.00', percent: null },
    ]);
    expect(await auditRows(w, 'pos.sale_recompute_mismatch')).toHaveLength(0);
    expect(await auditRows(w, 'pos.sale_payment_variance')).toHaveLength(0);

    const paper = await asOrg(w.orgId, (tx) => receiptPaperOf(tx, w.counter, { storeId: w.storeId, receiptId: s.receiptId }, RATES));
    expect(paper.charges).toEqual([
      { name: 'Service charge 10%', qty: 1, amount: '90.00' },
      { name: 'Levy 5%', qty: 1, amount: '45.00' },
      { name: 'Corkage', qty: 1, amount: '20.00' },
    ]);
    expect(paper.amountDue).toBe('1055.00');
    const list = await asOrg(w.orgId, (tx) => listTodaysSalesReceipts(tx, w.counter, { storeId: w.storeId }));
    expect(list.receipts[0]!.charges.map((c) => c.name)).toEqual(['Service charge 10%', 'Levy 5%', 'Corkage']);
  });

  it('the ledger takes only the pesos: the day posts the charges to 4500, and a refund gives back the stored pesos', async () => {
    const w = await world();
    const { s } = await percentSale(w);
    const [line] = await sql<{ id: string }[]>`select id from pos_sales_receipt_lines where receipt_id = ${s.receiptId}`;
    const [pay] = await sql<{ id: string }[]>`select id from pos_sales_receipt_payments where receipt_id = ${s.receiptId}`;
    // one of the four pork (900.00 / 4 = 225.00) + all the charges (155.00)
    const out = await asOrg(w.orgId, (tx) =>
      recordRefund(tx, w.manager, {
        storeId: w.storeId, pairingId: w.pairingId, requestId: uuid(), receiptId: s.receiptId, lines: [{ receiptLineId: line!.id, qty: 1 }],
        payments: [{ paymentId: pay!.id, amount: '380.00' }], reason: 'Customer returned it', refundCharges: true,
      }));
    expect(out.slip.charges).toBe('155.00');
    const res = await close(w, AT, await pinOf(w, w.managerId));
    const [day] = await sql<{ other_charges: string; total_sales: string }[]>`select other_charges::text, total_sales::text from sales_days where id = ${res.salesDayId!}`;
    expect(day).toEqual({ other_charges: '155.00', total_sales: '1000.00' });
    const verified = await asOrg(w.orgId, (tx) => verifySalesDay(tx, w.manager, res.salesDayId!));
    const lines = await journalLines(verified.journalEntryId);
    expect(lines.find((l) => l.code === '4500')).toMatchObject({ credit: '155.00' });
    const cents = (v: string) => Math.round(Number(v) * 100);
    expect(lines.reduce((a, l) => a + cents(l.debit), 0)).toBe(lines.reduce((a, l) => a + cents(l.credit), 0));
  });

  it('a bill discounted to nothing keeps its percent row at 0.00', async () => {
    const w = await world();
    const service = await on(w, 'Service charge', { percent: '10' });
    const s = await sell(w, {
      at: manila(D1, '19:00'), items: [{ item: w.menu.pork, qty: 1 }], expectTotal: '0.00',
      discounts: [{ lineIndex: 0, kind: 'custom', valueType: 'percent', value: '100', qty: 1 }],
      charges: [{ presetId: service.presetId }, { name: 'Corkage', unitAmount: '20.00' }],
      pay: [{ tenderId: w.cash, amount: '20.00' }],
    });
    expect((await receiptCharges(s.receiptId))[0]).toEqual({ name: 'Service charge', qty: 1, unit_amount: '0.00', amount: '0.00', percent: '10.00' });
  });

  it('offline: the replayed outbox prices to the centavo as the tablet did', async () => {
    const f = await fixture();
    await signedIn(f, f.counterId, f.managerId);
    const { presetId } = await on(f, 'Service charge', { percent: '12.5' });
    const sessionId = uuid();
    const lineId = uuid();
    const sale = salePayload(f, { sessionId, porkLineId: lineId, cashPaid: '562.50' });
    (sale.device as Record<string, unknown>).chargeTotal = '62.50';
    const r = await applyPosEvents({
      pairing: { pairingId: f.pairingId, orgId: f.orgId, storeId: f.storeId },
      events: [
        ev(1, 'stand.opened', f.counterId, standOpenedPayload(sessionId, f.stand7)),
        ev(2, 'lines.added', f.counterId, linesAddedPayload(sessionId, [{ lineId, item: f.menu.pork, qty: 2 }])),
        ev(3, 'charge.added', f.counterId, { chargeId: uuid(), sessionId, qty: 1, addedAtDevice: nowIso(), presetId }),
        ev(4, 'sale.completed', f.counterId, sale),
      ],
    }, RATES);
    expect(r.results.map((x) => x.status)).toEqual(['applied', 'applied', 'applied', 'applied']);
    expect(await receiptCharges(sale.receiptId as string)).toEqual([{ name: 'Service charge', qty: 1, unit_amount: '62.50', amount: '62.50', percent: '12.50' }]);
    expect(await auditRows(f, 'pos.sale_recompute_mismatch')).toHaveLength(0);
  });
});
