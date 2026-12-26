/**
 * T-778 WO-2 - an online take-out session is priced on the online channel, and an unconfirmed wallet order cannot be sold.
 * docs/tasks/778-wo-2.md. Real Postgres on a scratch "_test" database, through the T-525 fixture.
 *
 * MUTANT INDEX: price the online session on `store`; remove the wallet guard; make the guard also hit COD; lose the outside-hours sentence;
 * stamp the store daypart on an online line; drop the sold-a-la-carte or item-type check; run the guard before the voided answer.
 */
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { RefusalError } from '@shareat/db';
import { insDaypart, insDaypartOffer, insOffer, insOptionOffer, insRule, insRuleOffer, newItem } from '../../../db/tests/integration/_fixtures/t401-menu';
import { applyPosEvents } from '../../src/pos/inbox';
import { addLines, openStand, requestRefill } from '../../src/pos/order';
import { completeSale, getSessionBill, voidUnpaidSession } from '../../src/pos/sale';
import { soldOutToday } from '../../src/pos/sold-out';
import { redeemVoucher } from '../../src/vouchers/redeem';
import { asOrg, auditRows, closeAll, ev, eventsOf, fixture, nowIso, RATES, signedIn, sql, uid, uuid, type Fx, type Item } from './_fixtures/t525-pos';

const NOT_ONLINE = 'This item is not sold online.';
const CONFIRM_FIRST = 'Confirm the wallet payment first.';

let f: Fx;
let bento: Item; // store 120, online 150, required group "Sauce"
let plain: Item; // store 120, online 150, no options
let storeOnly: Item;
let onlineOnly: Item;
let withdrawnOnline: Item;
let noStation: Item;
let sauce: { group: string; both: string; storeOnly: string };
let extra: { both: string; storeOnly: string };
let needStoreValue: Item; // required group whose only value has no online offer

let seq = 0;
const who = () => ({ storeId: f.storeId, pairingId: f.pairingId });

// offers are stamped by the database clock and lines by this one: let the line's time be safely later
const settle = () => new Promise((r) => setTimeout(r, 100));

async function offered(name: string, o: { store?: string; online?: string; station?: boolean; type?: 'a_la_carte' | 'package' } = {}): Promise<Item> {
  const it = await newItem(f, o.type ?? 'a_la_carte', `${name} ${uid('x')}`);
  await insRule(f, it.variantId);
  if (o.store !== undefined) await insOffer(f, it.variantId, o.store);
  if (o.online !== undefined) await insOffer(f, it.variantId, o.online, null, 'online');
  if (o.station !== false) await sql`insert into kitchen_routes (org_id, store_id, menu_item_id, station_id, created_by) values (${f.orgId}, ${f.storeId}, ${it.itemId}, ${f.grill}, ${f.personId})`;
  await settle();
  return it;
}

/** An option group on one item; each value's deltas are per channel, absent = no offer on that channel. */
async function group(item: Item, min: number, values: { store?: string; online?: string }[]): Promise<{ group: string; values: string[] }> {
  const [g] = await sql<{ id: string }[]>`
    insert into menu_option_groups (org_id, name, selection_mode, min_selections, max_selections, status, created_by)
    values (${f.orgId}, ${uid('Grp')}, 'single', ${min}, 1, 'active', ${f.personId}) returning id`;
  const ids: string[] = [];
  for (const [i, v] of values.entries()) {
    const [val] = await sql<{ id: string }[]>`
      insert into menu_option_values (org_id, option_group_id, name, sort_order, status, created_by)
      values (${f.orgId}, ${g!.id}, ${uid('Val')}, ${i}, 'active', ${f.personId}) returning id`;
    ids.push(val!.id);
    if (v.store !== undefined) await insOptionOffer(f, val!.id, v.store);
    if (v.online !== undefined) await insOptionOffer(f, val!.id, v.online, null, 'online');
  }
  await sql`insert into menu_option_group_links (org_id, option_group_id, menu_item_id, status, created_by) values (${f.orgId}, ${g!.id}, ${item.itemId}, 'active', ${f.personId})`;
  return { group: g!.id, values: ids };
}

async function session(channel: 'store' | 'online'): Promise<string> {
  const id = uuid();
  await sql`insert into table_sessions (id, org_id, store_id, stand_id, mode, price_channel, heads_cashier, opened_by, opened_at_device, opened_on_pairing_id)
            values (${id}, ${f.orgId}, ${f.storeId}, ${null}, 'take_out', ${channel}, 0, ${f.counterId}, now(), ${f.pairingId})`;
  return id;
}

const line = (item: Item, o: { qty?: number; options?: string[]; variantId?: string } = {}) => ({
  lineId: uuid(), menuItemId: item.itemId, variantId: o.variantId ?? item.variantId, qty: o.qty ?? 1, addedAtDevice: nowIso(), ...(o.options ? { optionValueIds: o.options } : {}),
});
const add = (sessionId: string, l: ReturnType<typeof line>) => asOrg(f.orgId, (tx) => addLines(tx, f.counter, { ...who(), sessionId, lines: [l] }));
const priceOf = async (lineId: string) => (await sql<{ unit_price: string }[]>`select unit_price::text from table_session_lines where id = ${lineId}`)[0]?.unit_price;
const priceAdded = async (sessionId: string, l: ReturnType<typeof line>) => {
  await add(sessionId, l);
  return priceOf(l.lineId);
};

async function sentenceOf(p: Promise<unknown>): Promise<string> {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err, 'expected a refusal, got success').not.toBeNull();
  expect(err).toBeInstanceOf(RefusalError);
  return (err as RefusalError).userMessage;
}

async function order(sessionId: string, payMethod: 'wallet' | 'cod', confirmed = false): Promise<void> {
  await sql`
    insert into site_orders (org_id, store_id, status, contact_name, contact_phone, fulfilment, pay_method, lines, subtotal, delivery_fee, total, token_hash, checkout_jti, session_id, payment_confirmed_at, payment_confirmed_by, wallet_reference, tender_id)
    values (${f.orgId}, ${f.storeId}, 'accepted', 'Test Diner', '000000000', 'pickup', ${payMethod},
            ${sql.json([{ variantId: uuid(), optionValueIds: [], name: 'x', variantLabel: null, optionNames: [], qty: 1, unitPrice: '150.00' }])},
            '150.00', '0.00', '150.00', ${randomBytes(32).toString('hex')}, ${uid('jti')}, ${sessionId}, ${confirmed ? new Date() : null}, ${confirmed ? f.counterId : null}, ${confirmed ? 'REF-WO2' : null}, ${confirmed ? f.gcash : null})`;
}

/** The sale.completed input of one line at `amount`, paid in cash (or on the order's wallet tender). */
const sale = (sessionId: string, lineId: string, amount: string, o: { receiptId?: string; offline?: boolean; wallet?: boolean } = {}) => ({
  sessionId, receiptId: o.receiptId ?? uuid(), terminalNo: 1, terminalSeq: 9000 + ++seq, issuedAtDevice: nowIso(), offline: o.offline ?? false,
  device: { subtotal: amount, discountTotal: '0.00', total: amount, lines: [{ lineId, gross: amount, discountTotal: '0.00', net: amount }] },
  payments: [o.wallet ? { tenderId: f.gcash, amount, referenceNo: 'REF-WO2', toCheck: false } : { tenderId: f.cash, amount, toCheck: false }],
  seniors: [],
});
const pay = (input: ReturnType<typeof sale>) => asOrg(f.orgId, (tx) => completeSale(tx, f.counter, { ...who(), ...input }, RATES));
const receiptsOf = async (sessionId: string) => (await sql`select 1 from pos_sales_receipts where table_session_id = ${sessionId}`).length;

/** A daypart from `from` to `to` hours off the store clock; an end before its start runs over midnight. */
async function hoursFromNow(from: number, to: number): Promise<string> {
  const [t] = await sql<{ start: string; end: string }[]>`
    select to_char(local + make_interval(hours => ${from}), 'HH24:MI') as start, to_char(local + make_interval(hours => ${to}), 'HH24:MI') as end
    from (select now() at time zone 'Asia/Manila' as local) n`;
  return (await insDaypart(f, t!))[0]!.id;
}
const daypartOf = async (lineId: string) => (await sql<{ daypart_version_id: string | null }[]>`select daypart_version_id from table_session_lines where id = ${lineId}`)[0]!.daypart_version_id;

/** An online session with one line of `plain` on it. */
async function ready(): Promise<{ sessionId: string; lineId: string }> {
  const sessionId = await session('online');
  const l = line(plain);
  await add(sessionId, l);
  return { sessionId, lineId: l.lineId };
}

beforeAll(async () => {
  f = await fixture();
  await signedIn(f, f.counterId);
  bento = await offered('Bento', { store: '120', online: '150' });
  plain = await offered('Plain', { store: '120', online: '150' });
  storeOnly = await offered('Store only', { store: '120' });
  onlineOnly = await offered('Online only', { online: '150' });
  withdrawnOnline = await offered('Withdrawn online', { store: '120', online: '150' });
  await sql`insert into menu_offers (org_id, store_id, variant_id, channel, effective_from, withdrawn, created_by)
            values (${f.orgId}, ${f.storeId}, ${withdrawnOnline.variantId}, 'online', now(), true, ${f.personId})`;
  noStation = await offered('No station', { store: '120', online: '150', station: false });
  const s = await group(bento, 1, [{ store: '5', online: '20' }, { store: '5' }]);
  sauce = { group: s.group, both: s.values[0]!, storeOnly: s.values[1]! };
  const e = await group(plain, 0, [{ store: '5', online: '20' }, { store: '5' }]);
  extra = { both: e.values[0]!, storeOnly: e.values[1]! };
  needStoreValue = await offered('Needs a store sauce', { store: '120', online: '150' });
  await group(needStoreValue, 1, [{ store: '5' }]);
});
afterAll(closeAll);

describe('T-778 WO-2 online prices on lines', () => {
  it('an online session stores the online price, a store take-out stores the store price', async () => {
    expect(await priceAdded(await session('online'), line(plain))).toBe('150.00');
    expect(await priceAdded(await session('store'), line(plain))).toBe('120.00');
  });

  it('an option value adds its online delta on an online session only', async () => {
    expect(await priceAdded(await session('online'), line(plain, { options: [extra.both] }))).toBe('170.00');
    expect(await priceAdded(await session('store'), line(plain, { options: [extra.both] }))).toBe('125.00');
    expect(await priceAdded(await session('online'), line(bento, { options: [sauce.both] }))).toBe('170.00');
  });

  it('an item sold online only sells on an online session', async () => {
    expect(await priceAdded(await session('online'), line(onlineOnly))).toBe('150.00');
  });

  it('refuses an item, size or choice with no online offer, and writes nothing', async () => {
    const id = await session('online');
    expect(await sentenceOf(add(id, line(storeOnly)))).toBe(NOT_ONLINE);
    expect(await sentenceOf(add(id, line(withdrawnOnline)))).toBe(NOT_ONLINE);
    expect(await sentenceOf(add(id, line(plain, { variantId: uuid() })))).toBe(NOT_ONLINE);
    expect(await sentenceOf(add(id, { ...line(plain), menuItemId: uuid() }))).toBe(NOT_ONLINE);
    expect(await sentenceOf(add(id, line(plain, { options: [extra.storeOnly] })))).toBe(NOT_ONLINE);
    expect(await sql`select 1 from table_session_lines where session_id = ${id}`).toHaveLength(0);
    expect(await priceAdded(await session('store'), line(storeOnly))).toBe('120.00');
    expect(await priceAdded(await session('store'), line(plain, { options: [extra.storeOnly] }))).toBe('125.00');
  });

  it('a required choice group is judged on what is sold online', async () => {
    const id = await session('online');
    expect(await sentenceOf(add(id, line(needStoreValue)))).toBe(NOT_ONLINE);
    expect(await sentenceOf(add(id, line(bento)))).toMatch(/choose at least 1/);
    expect(await sentenceOf(add(await session('store'), line(needStoreValue)))).toMatch(/choose at least 1/);
  });

  it('tells an online item outside its hours when it is served, not that it is not sold online', async () => {
    const item = await offered('Later', { store: '120' });
    await insDaypartOffer(f, item.variantId, await hoursFromNow(2, 3), '150', null, 'online');
    await settle();
    expect(await sentenceOf(add(await session('online'), line(item)))).toMatch(/is not served at this hour/);
  });

  it('keeps the store daypart off an online line', async () => {
    const item = await offered('Dayparted', { online: '150' });
    await insDaypartOffer(f, item.variantId, await hoursFromNow(-2, 2), '120');
    await settle();
    const online = line(item);
    const store = line(item);
    expect(await priceAdded(await session('online'), online)).toBe('150.00');
    expect(await priceAdded(await session('store'), store)).toBe('120.00');
    expect(await daypartOf(online.lineId)).toBeNull();
    expect(await daypartOf(store.lineId)).not.toBeNull();
  });

  it('refuses an item not sold a la carte, and writes nothing', async () => {
    const notAlone = await offered('Not alone', { store: '120', online: '150' });
    await sql`update menu_items set sold_a_la_carte = false where id = ${notAlone.itemId}`;
    const id = await session('online');
    expect(await sentenceOf(add(id, line(notAlone)))).toBe(NOT_ONLINE);
    expect(await sql`select 1 from table_session_lines where session_id = ${id}`).toHaveLength(0);
  });

  it('refuses a package and a refill, by addLines and by requestRefill', async () => {
    const id = await session('online');
    await insOffer(f, f.menu.unli.variantId, '500', null, 'online');
    await insRuleOffer(f, f.menu.refillRice.variantId, { mode: 'fixed' });
    // a package flagged a la carte leaves only the item-type guard to refuse it
    await sql`update menu_items set sold_a_la_carte = true where id = ${f.menu.unli.itemId}`;
    await settle();
    expect(await sentenceOf(add(id, line(f.menu.unli)))).toBe(NOT_ONLINE);
    expect(await sentenceOf(add(id, line(f.menu.refillRice)))).toBe(NOT_ONLINE);
    const refill = { lineId: uuid(), menuItemId: f.menu.refillRice.itemId, qty: 1, addedAtDevice: nowIso() };
    expect(await sentenceOf(asOrg(f.orgId, (tx) => requestRefill(tx, f.kitchen, { ...who(), sessionId: id, lines: [refill] })))).toBe(NOT_ONLINE);
  });

  it('refuses a free voucher line and leaves the voucher unused', async () => {
    const [b] = await sql<{ id: string }[]>`
      insert into voucher_batches (org_id, reason, name, menu_item_id, expires_at, issued_by)
      values (${f.orgId}, 'promo', 'free', ${plain.itemId}, now() + interval '1 day', ${f.adminId}) returning id`;
    await sql`insert into vouchers (org_id, batch_id, code) values (${f.orgId}, ${b!.id}, 'ABCDEFGH')`;
    const sessionId = await session('online');
    expect(await sentenceOf(asOrg(f.orgId, (tx) => redeemVoucher(tx, f.counter, { ...who(), sessionId, code: 'ABCDEFGH' })))).toBe(NOT_ONLINE);
    expect((await sql<{ status: string }[]>`select status from vouchers where batch_id = ${b!.id}`)[0]!.status).toBe('active');
  });

  it('a sold-out item and an item with no kitchen station keep their own sentences', async () => {
    expect(await sentenceOf(add(await session('online'), line(noStation)))).toMatch(/no kitchen station/);
    const item = await offered('Sold out', { store: '120', online: '150' });
    const today = (await asOrg(f.orgId, (tx) => soldOutToday(tx, f.orgId, f.storeId))).businessDate;
    await sql`insert into menu_sold_out (org_id, store_id, menu_item_id, business_date, set_by_person_id, set_at)
              values (${f.orgId}, ${f.storeId}, ${item.itemId}, ${today}, ${f.counterId}, now() - interval '1 minute')`;
    expect(await sentenceOf(add(await session('online'), line(item)))).toMatch(/is sold out today/);
  });

  it('the bill and the receipt are priced from the online lines', async () => {
    const { sessionId, lineId } = await ready();
    const bill = await asOrg(f.orgId, (tx) => getSessionBill(tx, f.counter, { storeId: f.storeId, sessionId }, RATES));
    expect(bill.pricing.total).toBe('150.00');
    const input = sale(sessionId, lineId, '150.00');
    await pay(input);
    expect((await sql<{ total: string }[]>`select total::text from pos_sales_receipts where id = ${input.receiptId}`)[0]!.total).toBe('150.00');
  });

  it('a take-out opened by openStand stays on the store price', async () => {
    const sessionId = uuid();
    const l = line(plain);
    await asOrg(f.orgId, (tx) => openStand(tx, f.counter, { ...who(), sessionId, mode: 'take_out', headsCashier: 0, openedAtDevice: nowIso(), lines: [l] }));
    expect(await priceOf(l.lineId)).toBe('120.00');
  });
});

describe('T-778 WO-2 the wallet guard of completeSale', () => {
  it('refuses a wallet order whose payment is not confirmed and records nothing', async () => {
    const { sessionId, lineId } = await ready();
    await order(sessionId, 'wallet');
    expect(await sentenceOf(pay(sale(sessionId, lineId, '150.00')))).toBe(CONFIRM_FIRST);
    expect(await receiptsOf(sessionId)).toBe(0);
    expect((await sql<{ status: string }[]>`select status from table_sessions where id = ${sessionId}`)[0]!.status).toBe('open');
  });

  it.each([
    ['a confirmed wallet order', 'wallet', true],
    ['a cash on delivery order', 'cod', false],
  ] as const)('sells %s', async (_n, method, confirmed) => {
    const { sessionId, lineId } = await ready();
    await order(sessionId, method, confirmed);
    await pay(sale(sessionId, lineId, '150.00', { wallet: confirmed }));
    expect(await receiptsOf(sessionId)).toBe(1);
  });

  it('sells an online session with no linked order', async () => {
    const { sessionId, lineId } = await ready();
    await pay(sale(sessionId, lineId, '150.00'));
    expect(await receiptsOf(sessionId)).toBe(1);
  });

  it('answers the replay of a recorded sale before the guard', async () => {
    const { sessionId, lineId } = await ready();
    await order(sessionId, 'wallet', true);
    const input = sale(sessionId, lineId, '150.00', { wallet: true });
    await pay(input);
    await sql`update site_orders set payment_confirmed_at = null, payment_confirmed_by = null where session_id = ${sessionId}`;
    expect((await pay(input)).wrote).toBe(false);
  });

  it('answers a voided session before the guard', async () => {
    const { sessionId, lineId } = await ready();
    await order(sessionId, 'wallet');
    await asOrg(f.orgId, (tx) => voidUnpaidSession(tx, f.counter, { ...who(), sessionId, reason: 'Diner left', voidedAtDevice: nowIso(), offline: true }));
    expect(await sentenceOf(pay(sale(sessionId, lineId, '150.00')))).toBe('This table was voided.');
  });

  it('a sale taken offline is refused the same way and the event is kept for a manager', async () => {
    const { sessionId, lineId } = await ready();
    await order(sessionId, 'wallet');
    const payload = sale(sessionId, lineId, '150.00', { offline: true });
    const r = await applyPosEvents({ pairing: { pairingId: f.pairingId, orgId: f.orgId, storeId: f.storeId }, events: [ev(1, 'sale.completed', f.counterId, payload)] }, RATES);
    expect(r.results.map((x) => x.status)).toEqual(['quarantined']);
    const kept = (await eventsOf(f)).find((x) => x.kind === 'sale.completed')!;
    expect(kept.status).toBe('quarantined');
    expect(kept.error).toContain(CONFIRM_FIRST);
    expect(await receiptsOf(sessionId)).toBe(0);
  });

  it('a tablet that sends the store price for an online session is recorded at the server price, with a mismatch row', async () => {
    const { sessionId, lineId } = await ready();
    const before = (await auditRows(f, 'pos.sale_recompute_mismatch')).length;
    const input = sale(sessionId, lineId, '120.00');
    await pay(input);
    expect((await sql<{ total: string; device_total: string }[]>`select total::text, device_total::text from pos_sales_receipts where id = ${input.receiptId}`)[0]).toEqual({ total: '150.00', device_total: '120.00' });
    expect((await auditRows(f, 'pos.sale_recompute_mismatch')).length).toBe(before + 1);
    expect((await auditRows(f, 'pos.sale_payment_shortfall')).at(-1)!.after).toMatchObject({ gap: '30.00' });
  });
});
