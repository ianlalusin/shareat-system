/** T-778 WO-5 - the POS world of t525 plus two dishes sold online on two kitchen stations, website orders written straight to the table, and a till sale. */
import { randomBytes } from 'node:crypto';
import { expect } from 'vitest';

import { RefusalError } from '@shareat/db';
import { insOffer, insRule, newItem } from '../../../../db/tests/integration/_fixtures/t401-menu';
import { acceptSiteOrder, confirmWalletPayment } from '../../../src/site/staff';
import { completeSale, getSessionBill } from '../../../src/pos/sale';
import { asOrg, fixture, nowIso, RATES, signedIn, sql, uid, uuid, type Fx, type Item } from './t525-pos';

export async function shop() {
  const f = await fixture();
  await signedIn(f, f.counterId);
  const [bar] = await sql<{ id: string }[]>`insert into kitchen_stations (org_id, store_id, name, created_by) values (${f.orgId}, ${f.storeId}, 'Bar', ${f.personId}) returning id`;
  const offered = async (name: string, store: string, online: string, station: string): Promise<Item> => {
    const it = await newItem(f, 'a_la_carte', `${name} ${uid('x')}`);
    await insRule(f, it.variantId);
    await insOffer(f, it.variantId, store);
    await insOffer(f, it.variantId, online, null, 'online');
    await sql`insert into kitchen_routes (org_id, store_id, menu_item_id, station_id, created_by) values (${f.orgId}, ${f.storeId}, ${it.itemId}, ${station}, ${f.personId})`;
    return it;
  };
  const bento = await offered('Bento', '120', '150', f.grill);
  const juice = await offered('Juice', '40', '60', bar!.id);
  // offers are stamped by the database clock and orders are read at their own time: let the order be safely later
  await new Promise((r) => setTimeout(r, 100));
  return { f, bento, juice, bar: bar!.id };
}
export type Shop = Awaited<ReturnType<typeof shop>>;

export const PHONE = '+639170000123';
export const NAME = 'Zyxwv Diner';

export interface OrderOpts {
  payMethod?: 'cod' | 'wallet';
  status?: string;
  delivery?: boolean;
  fee?: string;
  total?: string;
  notes?: string | null;
  storeId?: string;
  lines?: { item: Item; qty: number; unitPrice: string }[];
}

/** One website order: 2 bento + 1 juice online (360.00), pickup, cash, `placed` unless told otherwise. */
export async function order(s: Shop, o: OrderOpts = {}): Promise<string> {
  const { f } = s;
  const payMethod = o.payMethod ?? 'cod';
  const lines = o.lines ?? [{ item: s.bento, qty: 2, unitPrice: '150.00' }, { item: s.juice, qty: 1, unitPrice: '60.00' }];
  const sub = lines.reduce((a, l) => a + Math.round(Number(l.unitPrice) * 100) * l.qty, 0);
  const fee = o.delivery ? o.fee ?? '50.00' : '0.00';
  const total = o.total ?? ((sub + Math.round(Number(fee) * 100)) / 100).toFixed(2);
  const [row] = await sql<{ id: string }[]>`
    insert into site_orders (org_id, store_id, status, contact_name, contact_phone, fulfilment, address, notes, pay_method, lines, subtotal, delivery_fee, total, token_hash, checkout_jti)
    values (${f.orgId}, ${o.storeId ?? f.storeId}, ${o.status ?? (payMethod === 'wallet' ? 'awaiting_payment' : 'placed')}, ${NAME}, ${PHONE},
            ${o.delivery ? 'delivery' : 'pickup'}, ${o.delivery ? '1 Test Street' : null}, ${o.notes ?? null}, ${payMethod},
            ${sql.json(lines.map((l) => ({ variantId: l.item.variantId, optionValueIds: [], name: 'x', variantLabel: null, optionNames: [], qty: l.qty, unitPrice: l.unitPrice })))},
            ${(sub / 100).toFixed(2)}, ${fee}, ${total}, ${randomBytes(32).toString('hex')}, ${uid('jti')})
    returning id`;
  return row!.id;
}

export const at = (s: Shop, orderId: string) => ({ storeId: s.f.storeId, pairingId: s.f.pairingId, orderId });
export const accept = (s: Shop, orderId: string, actor = s.f.counter) => asOrg(s.f.orgId, (tx) => acceptSiteOrder(tx, actor, at(s, orderId)));
/** Each order gets its own reference: one wallet payment cannot stand for two orders. */
export const confirm = (s: Shop, orderId: string, over: Record<string, unknown> = {}) =>
  asOrg(s.f.orgId, (tx) => confirmWalletPayment(tx, s.f.counter, { ...at(s, orderId), reference: `REF-${orderId.slice(-12)}`, tenderId: s.f.gcash, checkedApp: true, ...over }));

export async function sentenceOf(p: Promise<unknown>): Promise<string> {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err, 'expected a refusal, got success').not.toBeNull();
  if (err instanceof RefusalError) return err.userMessage;
  const e = err as { name?: string; userMessage?: string; message: string };
  return e.userMessage ?? `${e.name}: ${e.message}`;
}

export const orderRow = async (id: string) =>
  (await sql<{ status: string; session_id: string | null; confirmed: boolean; wallet_reference: string | null; tender_id: string | null; payment_confirmed_by: string | null; cancel_reason: string | null }[]>`
    select status, session_id, payment_confirmed_at is not null as confirmed, wallet_reference, tender_id, payment_confirmed_by, cancel_reason from site_orders where id = ${id}`)[0]!;
export const eventKinds = async (id: string) =>
  (await sql<{ kind: string; by_person_id: string | null }[]>`select kind, by_person_id from site_order_events where order_id = ${id} order by at, id`).map((e) => e.kind);
export const sessionLines = (sessionId: string) =>
  sql<{ id: string; qty: number; unit_price: string; note: string | null; kitchen_station_id: string; kitchen_status: string }[]>`
    select id, qty, unit_price::text, note, kitchen_station_id, kitchen_status from table_session_lines where session_id = ${sessionId} order by table_session_lines.unit_price desc`;
export const chargesOf = (sessionId: string) =>
  sql<{ name: string; unit_amount: string; qty: number; status: string }[]>`select name, unit_amount::text, qty, status from table_session_charges where session_id = ${sessionId}`;
export const sessionOf = async (id: string) =>
  (await sql<{ status: string; mode: string; price_channel: string; heads_cashier: number; seating_note: string | null }[]>`
    select status, mode, price_channel, heads_cashier, seating_note from table_sessions where id = ${id}`)[0];
export const siteAudit = (f: Fx) =>
  sql<{ action: string; actor_person_id: string; store_id: string; entity_id: string; before: unknown; after: unknown }[]>`
    select action, actor_person_id, store_id, entity_id, before, after from audit_log where org_id = ${f.orgId} and action like 'site_order.%' order by recorded_at, id`;

let seq = 7000;
/** The sale the Pay screen rings: what the server says is due, on a confirmed order's wallet tender, else cash. */
export async function pay(
  s: Shop,
  sessionId: string,
  till: { pairingId: string; terminalNo: number } = { pairingId: s.f.pairingId, terminalNo: 1 },
  payments?: { tenderId: string; amount: string; referenceNo?: string; toCheck: boolean }[],
) {
  const { f } = s;
  const bill = await asOrg(f.orgId, (tx) => getSessionBill(tx, f.counter, { storeId: f.storeId, sessionId }, RATES));
  const p = bill.pricing;
  const [sent] = await sql<{ tender_id: string; wallet_reference: string }[]>`
    select tender_id, wallet_reference from site_orders where session_id = ${sessionId} and payment_confirmed_at is not null`;
  return asOrg(f.orgId, (tx) =>
    completeSale(
      tx,
      f.counter,
      {
        storeId: f.storeId, pairingId: till.pairingId, sessionId, receiptId: uuid(), terminalNo: till.terminalNo, terminalSeq: ++seq, issuedAtDevice: nowIso(), offline: false,
        device: { subtotal: p.subtotal, discountTotal: p.discountTotal, total: p.total, chargeTotal: p.chargeTotal, lines: p.lines.map((l) => ({ lineId: l.lineId, gross: l.gross, discountTotal: l.discountTotal, net: l.net })) },
        payments: payments ?? [{ tenderId: sent?.tender_id ?? f.cash, amount: p.amountDue, ...(sent ? { referenceNo: sent.wallet_reference } : {}), toCheck: false }],
        seniors: [],
      },
      RATES,
    ),
  );
}
export const receiptsOf = async (sessionId: string) => (await sql`select 1 from pos_sales_receipts where table_session_id = ${sessionId}`).length;
