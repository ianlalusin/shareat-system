import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * T-723 (diner app C3) - a phone asks for add-ons and refills; staff confirm on the POS. On real PostgreSQL. docs/tasks/723-diner-orders.md "Tests".
 * Every test names the rule it kills. Request refused for each rule-3 check; idempotent replay and different-content replay; the HARD refill pacing for a diner (each of the three gates) while staff
 * stay advisory; confirm writes the lines through addLines / requestRefill with the SERVER's price and the confirming person; a paid table is refused; decline and expiry; a diner reads only its own
 * requests; capability denials (the diner cannot confirm; a person with neither right cannot; a server's phone can).
 */
import { AuthorizationError } from '@shareat/auth';
import { RefusalError, withDinerPrincipal } from '@shareat/db';
import {
  DinerRefusal,
  confirmDinerRequest,
  declineDinerRequest,
  dinerRequestCounts,
  issueDinerJoinCode,
  joinTableByCode,
  listDinerRequests,
  listDinerRequestsForPos,
  submitDinerRequest,
  type DinerRequestInput,
} from '../../src/diner';
import { LINES_PER_ORDER_MAX, LINE_QTY_MAX, requestRefill } from '../../src/pos/order';
import { openStand } from '../../src/pos';
import { asOrg, closeAll, fixture, makeServer0240, makeStaff, newStand, nowIso, sql, stateVersionOf, uuid, type Fx } from './_fixtures/t525-pos';
import { newItem, insRule } from '../../../db/tests/integration/_fixtures/t401-menu';

afterAll(closeAll);

const LINK = { secret: 'x'.repeat(40), baseUrl: 'https://diner.example.test' };
interface Seat {
  sessionId: string;
  participantId: string;
  version: number;
}

let f: Fx;
let t: Seat; // an a la carte table
let tp: Seat; // a package table (rice refills)
let tp2: Seat; // the second phone of the package table

async function appOn(): Promise<void> {
  await sql`insert into business_rule_values (org_id, key, value, effective_from, reason) values (${f.orgId}, 'customer.app_enabled', '1', '2000-01-01', 'T-723 test')`;
  await sql`update pos_stores set diner_app_enabled = true where org_id = ${f.orgId} and store_id = ${f.storeId}`;
}
/** business_rule_values is append-only: a rule is set (and put back) by a row with a LATER effective_from. */
let ruleDay = 2;
async function setRule(key: string, value: string): Promise<void> {
  await sql`insert into business_rule_values (org_id, key, value, effective_from, reason) values (${f.orgId}, ${key}, ${value}, ${`2000-01-${String(ruleDay++).padStart(2, '0')}`}, 'T-723 test')`;
}
/** `package`: the table was sold a package, sent and served long ago; `fresh` = sent just now and not served (a line is frozen once written, so its time is set at insert). */
async function openTable(o: { package?: boolean; fresh?: boolean; heads?: number } = {}): Promise<{ sessionId: string; code: string; lineId: string | null }> {
  const stand = await newStand(f);
  const sessionId = uuid();
  await asOrg(f.orgId, (tx) => openStand(tx, f.counter, { storeId: f.storeId, pairingId: f.pairingId, sessionId, mode: 'dine_in', standId: stand.id, headsCashier: o.heads ?? 2, openedAtDevice: nowIso(), lines: [] } as never));
  let lineId: string | null = null;
  if (o.package) {
    lineId = uuid();
    const heads = o.heads ?? 2;
    if (o.fresh) {
      await sql`insert into table_session_lines (id, org_id, store_id, session_id, kind, menu_item_id, menu_item_variant_id, name, qty, unit_price, added_by, added_at_device)
                values (${lineId}, ${f.orgId}, ${f.storeId}, ${sessionId}, 'package', ${f.menu.unli.itemId}, ${f.menu.unli.variantId}, 'Unli Grill', ${heads}, 449, ${f.counterId}, now())`;
    } else {
      await sql`insert into table_session_lines (id, org_id, store_id, session_id, kind, menu_item_id, menu_item_variant_id, name, qty, unit_price, added_by, added_at_device, served_qty, served_at_device, kitchen_status)
                values (${lineId}, ${f.orgId}, ${f.storeId}, ${sessionId}, 'package', ${f.menu.unli.itemId}, ${f.menu.unli.variantId}, 'Unli Grill', ${heads}, 449, ${f.counterId}, now() - interval '2 hours', ${heads}, now() - interval '1 hour', 'served')`;
    }
  }
  const issued = await asOrg(f.orgId, (tx) => issueDinerJoinCode(tx, f.counter, { storeId: f.storeId, sessionId, pairingId: null }, LINK));
  return { sessionId, code: issued.code, lineId };
}
async function join(sessionId: string, code: string, device: string): Promise<Seat> {
  const j = await withDinerPrincipal(f.orgId, (tx) => joinTableByCode(tx, { orgId: f.orgId, deviceHash: `${device}-${sessionId}`, ipHash: 'ip' }, code));
  return { sessionId, participantId: j.participantId, version: j.version };
}
const acc = (s: Seat) => ({ orgId: f.orgId, ...s });
const send = (s: Seat, i: Partial<DinerRequestInput> & { lines: DinerRequestInput['lines'] }) => withDinerPrincipal(f.orgId, (tx) => submitDinerRequest(tx, acc(s), { requestId: uuid(), kind: 'addon', ...i }));
const refused = async (p: Promise<unknown>): Promise<DinerRefusal> => {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(DinerRefusal);
    return e as DinerRefusal;
  }
  throw new Error('expected a refusal');
};
/** Opens several connections first, so the concurrent sends of a race test really overlap instead of the first finishing while the second is still connecting. */
const warmPool = () => Promise.all([1, 2, 3, 4, 5, 6].map(() => withDinerPrincipal(f.orgId, async (tx) => tx.execute('select pg_sleep(0.2)' as never))));
const pork = () => ({ variantId: f.menu.pork.variantId, qty: 1 });
const rice = () => ({ variantId: f.menu.refillRice.variantId, qty: 1 });
const confirm = (requestId: string, actor = f.counter) => asOrg(f.orgId, (tx) => confirmDinerRequest(tx, actor, { storeId: f.storeId, pairingId: f.pairingId, requestId }));
const linesOf = (sessionId: string) =>
  sql<{ id: string; kind: string; name: string; qty: number; unit_price: string; added_by: string }[]>`select id, kind, name, qty, unit_price::text, added_by from table_session_lines where session_id = ${sessionId} and kind <> 'package' order by added_at_device, id`;
const setTimings = (cool: number, kitchen: number, first: number) =>
  sql`update pos_stores set refill_cooldown_seconds = ${cool}, refill_kitchen_minutes = ${kitchen}, refill_first_serving_minutes = ${first} where org_id = ${f.orgId} and store_id = ${f.storeId}`;
const businessDate = async () => (await sql<{ d: string }[]>`select to_char((now() at time zone 'Asia/Manila') - interval '4 hours', 'YYYY-MM-DD') d`)[0]!.d;

beforeAll(async () => {
  f = await fixture();
  await appOn();
  const a = await openTable();
  t = await join(a.sessionId, a.code, 'a');
  const b = await openTable({ package: true });
  tp = await join(b.sessionId, b.code, 'a');
  tp2 = await join(b.sessionId, b.code, 'b');
});

describe('T-723 sending a request (the phone)', () => {
  it('✅ an add-on request is stored pending, with NO price and NO bill line [kills: ruling 1 a diner never writes a bill line]', async () => {
    const before = await stateVersionOf(f);
    const { request, replay } = await send(t, { lines: [pork()] });
    expect(replay).toBe(false);
    expect(request).toMatchObject({ kind: 'addon', status: 'pending' });
    expect(request.lines).toEqual([{ itemId: f.menu.pork.itemId, variantId: f.menu.pork.variantId, optionValueIds: [], name: 'Pork belly', variantLabel: null, optionNames: [], qty: 1 }]);
    expect(await linesOf(t.sessionId)).toEqual([]);
    const [row] = await sql<{ lines: unknown }[]>`select lines from diner_order_requests where id = ${request.id}`;
    // keys and values only: ids are random hex, so a bare '250' could match an id by chance
    const stored = JSON.stringify(row!.lines);
    expect(stored).not.toMatch(/"[^"]*(price|amount)[^"]*"\s*:/i);
    expect(stored).not.toMatch(/:\s*"?250(\.0+)?"?[,}]/);
    expect(await stateVersionOf(f), 'the POS polls state_version: a new request bumps it').toBeGreaterThan(before);
  });

  it('✗ a revoked phone, a closed table and the app switched off are refused with the join screen\'s sentence [kills: rule 3 session open, participant valid, app on]', async () => {
    const x = await openTable();
    const s = await join(x.sessionId, x.code, 'a');
    await sql`update diner_participants set revoked_at = now() where id = ${s.participantId}`;
    expect((await refused(send(s, { lines: [pork()] }))).code).toBe('DINER_ENDED');
    const y = await openTable();
    const s2 = await join(y.sessionId, y.code, 'a');
    await sql`update pos_stores set diner_app_enabled = false where store_id = ${f.storeId}`;
    expect((await refused(send(s2, { lines: [pork()] }))).code).toBe('DINER_OFF');
    await sql`update pos_stores set diner_app_enabled = true where store_id = ${f.storeId}`;
    await sql`update table_sessions set status = 'voided', voided_by = ${f.counterId}, void_reason = 'test', voided_at_device = now() where id = ${y.sessionId}`;
    expect((await refused(send(s2, { lines: [pork()] }))).code).toBe('DINER_ENDED');
  });

  it('✗ an item that is not on the diner menu (not diner_orderable, unknown, a package) is refused [kills: rule 3 items diner-orderable]', async () => {
    await sql`update menu_items set diner_orderable = false where id = ${f.menu.cola.itemId}`;
    expect((await refused(send(t, { lines: [{ variantId: f.menu.cola.variantId, qty: 1 }] }))).userMessage).toMatch(/not on the menu any more/);
    await sql`update menu_items set diner_orderable = true where id = ${f.menu.cola.itemId}`;
    expect((await refused(send(t, { lines: [{ variantId: uuid(), qty: 1 }] }))).userMessage).toMatch(/not on the menu any more/);
    expect((await refused(send(t, { lines: [{ variantId: f.menu.unli.variantId, qty: 1 }] }))).userMessage, 'a package is sold at the till').toMatch(/not on the menu any more/);
  });

  it('✗ a sold-out item is refused with the sold-out sentence [kills: rule 3 not sold out]', async () => {
    const [mark] = await sql<{ id: string }[]>`insert into menu_sold_out (org_id, store_id, menu_item_id, variant_id, business_date, set_by_person_id) values (${f.orgId}, ${f.storeId}, ${f.menu.cola.itemId}, null, ${await businessDate()}, ${f.counterId}) returning id`;
    expect((await refused(send(t, { lines: [{ variantId: f.menu.cola.variantId, qty: 1 }] }))).userMessage).toBe('Cola is sold out today.');
    await sql`update menu_sold_out set cleared_at = now(), cleared_by_person_id = ${f.counterId} where id = ${mark!.id}`;
  });

  it('✗ option rules: a required group left empty, too many, and a value that is not offered [kills: rule 3 option min/max]', async () => {
    const it = await newItem(f, 'a_la_carte', 'Wings');
    await insRule(f, it.variantId);
    await sql`insert into menu_offers (org_id, store_id, variant_id, channel, amount, withdrawn, created_by) values (${f.orgId}, ${f.storeId}, ${it.variantId}, 'store', 180, false, ${f.personId})`;
    await sql`insert into kitchen_routes (org_id, store_id, menu_item_id, station_id, created_by) values (${f.orgId}, ${f.storeId}, ${it.itemId}, ${f.grill}, ${f.personId})`;
    const [g] = await sql<{ id: string }[]>`insert into menu_option_groups (org_id, name, selection_mode, min_selections, max_selections, created_by) values (${f.orgId}, 'Flavour', 'multi', 1, 2, ${f.personId}) returning id`;
    const vals: string[] = [];
    for (const n of ['Garlic', 'Buffalo', 'Honey']) {
      const [v] = await sql<{ id: string }[]>`insert into menu_option_values (org_id, option_group_id, name, sort_order, created_by) values (${f.orgId}, ${g!.id}, ${n}, 1, ${f.personId}) returning id`;
      await sql`insert into menu_option_offers (org_id, store_id, option_value_id, channel, price_delta, created_by) values (${f.orgId}, ${f.storeId}, ${v!.id}, 'store', 10, ${f.personId})`;
      vals.push(v!.id);
    }
    await sql`insert into menu_option_group_links (org_id, option_group_id, menu_item_id, variant_id, sort_order, created_by) values (${f.orgId}, ${g!.id}, ${it.itemId}, null, 0, ${f.personId})`;
    const line = (optionValueIds: string[]) => ({ variantId: it.variantId, qty: 1, optionValueIds });
    expect((await refused(send(t, { lines: [line([])] }))).userMessage).toMatch(/choose one for Flavour/);
    expect((await refused(send(t, { lines: [line(vals)] }))).userMessage).toMatch(/at most 2 for Flavour/);
    expect((await refused(send(t, { lines: [line([uuid()])] }))).userMessage).toMatch(/not available any more/);
    const ok = await send(t, { lines: [line([vals[0]!, vals[1]!])] });
    expect([...ok.request.lines[0]!.optionNames].sort()).toEqual(['Buffalo', 'Garlic']);
  });

  it('✗ the SAME caps staff are held to: quantity per line and lines per request [kills: rule 3 caps, one copy]', async () => {
    expect((await refused(send(t, { lines: [{ ...pork(), qty: LINE_QTY_MAX + 1 }] }))).userMessage).toMatch(new RegExp(`1 to ${LINE_QTY_MAX}`));
    expect((await refused(send(t, { lines: [{ ...pork(), qty: 0 }] }))).code).toBe('DINER_ORDER_REFUSED');
    const many = Array.from({ length: LINES_PER_ORDER_MAX + 1 }, (_, i) => ({ variantId: f.menu.pork.variantId, qty: 1, optionValueIds: [`${i}`] }));
    expect((await refused(send(t, { lines: many }))).userMessage).toMatch(new RegExp(`at most ${LINES_PER_ORDER_MAX}`));
  });

  it('✗ add-ons and refills are separate requests, and an a la carte table cannot refill [kills: rule 4 only on a package table]', async () => {
    expect((await refused(send(tp, { lines: [rice()] }))).userMessage).toMatch(/Refills are asked from the Refills section/);
    expect((await refused(send(tp, { kind: 'refill', lines: [pork()] }))).userMessage).toMatch(/Add-ons are ordered separately/);
    expect((await refused(send(t, { kind: 'refill', lines: [rice()] }))).userMessage).toMatch(/not on the menu any more|no package/);
  });
});

describe('T-723 replay', () => {
  it('✅ the same id with the same content is a no-op returning the stored request [kills: ruling 2 idempotency]', async () => {
    const x = await openTable();
    const s = await join(x.sessionId, x.code, 'a');
    const input = { requestId: uuid(), kind: 'addon' as const, lines: [pork(), { variantId: f.menu.cola.variantId, qty: 2 }] };
    const first = await withDinerPrincipal(f.orgId, (tx) => submitDinerRequest(tx, acc(s), input));
    const again = await withDinerPrincipal(f.orgId, (tx) => submitDinerRequest(tx, acc(s), { ...input, lines: [...input.lines].reverse() }));
    expect(first.replay).toBe(false);
    expect(again).toMatchObject({ replay: true, request: { id: input.requestId, status: 'pending' } });
    expect((await sql`select 1 from diner_order_requests where id = ${input.requestId}`).length).toBe(1);
  });

  it('✗ the same id with different content is refused; another phone\'s id is not usable [kills: ruling 2 different content = refused]', async () => {
    const x = await openTable();
    const s = await join(x.sessionId, x.code, 'a');
    const s2 = await join(x.sessionId, x.code, 'b');
    const input = { requestId: uuid(), kind: 'addon' as const, lines: [pork()] };
    await withDinerPrincipal(f.orgId, (tx) => submitDinerRequest(tx, acc(s), input));
    expect((await refused(withDinerPrincipal(f.orgId, (tx) => submitDinerRequest(tx, acc(s), { ...input, lines: [{ ...pork(), qty: 2 }] })))).code).toBe('DINER_REQUEST_CHANGED');
    expect((await refused(withDinerPrincipal(f.orgId, (tx) => submitDinerRequest(tx, acc(s2), input)))).code, "a participant cannot take over or probe another one's id").toBe('DINER_ORDER_REFUSED');
  });
});

describe('T-723 refills: HARD for a diner, advisory for staff', () => {
  it('✅ a meat is one at a time, a side up to pos.refill_side_max; the same refill cannot be queued twice [kills: rule 4 meat qty 1, side max]', async () => {
    await setTimings(0, 1, 1);
    expect((await refused(send(tp, { kind: 'refill', lines: [{ ...rice(), qty: 2 }] }))).userMessage).toMatch(/one refill per request/);
    await sql`update menu_items set refill_is_side = true where id = ${f.menu.refillRice.itemId}`;
    expect((await refused(send(tp, { kind: 'refill', lines: [{ ...rice(), qty: 99 }] }))).userMessage).toMatch(/or fewer at a time/);
    const ok = await send(tp, { kind: 'refill', lines: [{ ...rice(), qty: 1 }] });
    expect(ok.request).toMatchObject({ kind: 'refill', status: 'pending' });
    expect((await refused(send(tp, { kind: 'refill', lines: [rice()] }))).userMessage, 'the same refill already waiting for staff').toMatch(/already waiting/);
    await sql`update menu_items set refill_is_side = false where id = ${f.menu.refillRice.itemId}`;
    await sql`update diner_order_requests set status = 'declined', decided_by = ${f.counterId}, decided_at = now(), decline_reason = 'test' where id = ${ok.request.id}`;
  });

  it('✗ gate 3: the first serving is not out yet -> "Your next refill can be asked in N min."; staff are not blocked [kills: rule 4 first-serving gate]', async () => {
    const x = await openTable({ package: true, fresh: true });
    const s = await join(x.sessionId, x.code, 'a');
    await setTimings(0, 1, 20);
    const e = await refused(send(s, { kind: 'refill', lines: [rice()] }));
    expect(e.userMessage).toMatch(/^Your next refill can be asked in \d+ min\.$/);
    expect(Number(/in (\d+) min/.exec(e.userMessage)![1])).toBeGreaterThanOrEqual(19);
    expect((e as { retryAfterMs?: number }).retryAfterMs, 'T-738 S4: exact wait, about 20 min').toBeGreaterThan(19 * 60_000);
    expect((e as { retryAfterMs?: number }).retryAfterMs).toBeLessThanOrEqual(20 * 60_000 + 2_000);
    // staff stay advisory: the same table, the same refill, no block
    const staff = await asOrg(f.orgId, (tx) => requestRefill(tx, f.kitchen, { storeId: f.storeId, pairingId: f.pairingId, sessionId: x.sessionId, lines: [{ lineId: uuid(), menuItemId: f.menu.refillRice.itemId, qty: 1, addedAtDevice: nowIso() }] }));
    expect(staff.wrote).toBe(true);
    await sql`update table_session_lines set served_qty = qty, served_at_device = now() - interval '5 minutes', kitchen_status = 'served' where session_id = ${x.sessionId} and kind in ('package', 'refill')`;
    expect((await send(s, { kind: 'refill', lines: [rice()] })).request.status, 'package served: first-serving gate open').toBe('pending');
  });

  it('✗ gate 2: the last refill is still in the kitchen; gate 1: within the cooldown after a serve; 0 turns pacing off [kills: rule 4 kitchen and cooldown gates]', async () => {
    const x = await openTable({ package: true });
    const s = await join(x.sessionId, x.code, 'a');
    const refillId = uuid();
    await sql`insert into table_session_lines (id, org_id, store_id, session_id, kind, menu_item_id, menu_item_variant_id, name, qty, unit_price, added_by, added_at_device)
              values (${refillId}, ${f.orgId}, ${f.storeId}, ${x.sessionId}, 'refill', ${f.menu.refillRice.itemId}, ${f.menu.refillRice.variantId}, 'Rice refill', 1, 0, ${f.counterId}, now() - interval '2 minutes')`;
    await setTimings(0, 10, 20);
    const kitchen = await refused(send(s, { kind: 'refill', lines: [rice()] }));
    expect(kitchen.userMessage, 'in the kitchen for 2 of 10 minutes').toMatch(/in (7|8) min\./);
    expect(Math.abs(((kitchen as { retryAfterMs?: number }).retryAfterMs ?? -1) - 8 * 60_000), 'T-738 S4: the real remaining wait, not rounded up, +-2 s').toBeLessThanOrEqual(2_000);
    await sql`update table_session_lines set served_qty = 1, served_at_device = now() - interval '20 seconds', kitchen_status = 'served' where id = ${refillId}`;
    await setTimings(60, 10, 20);
    const cool = await refused(send(s, { kind: 'refill', lines: [rice()] }));
    expect(cool.userMessage, 'served 20 s ago, cooldown 60 s').toBe('Your next refill can be asked in 1 min.');
    expect(Math.abs(((cool as { retryAfterMs?: number }).retryAfterMs ?? -1) - 40_000), 'T-738 S4: 40 s left, not the rounded 60 s, +-2 s').toBeLessThanOrEqual(2_000);
    await setTimings(0, 10, 20);
    expect((await send(s, { kind: 'refill', lines: [rice()] })).request.status, 'cooldown 0 = no pacing').toBe('pending');
  });
});

describe('T-723 confirm (the POS)', () => {
  it('✅ confirm writes the line through addLines at the SERVER price, as the confirming person, billed now; a retried confirm writes nothing more [kills: ruling 1 re-price and idempotent]', async () => {
    const x = await openTable();
    const s = await join(x.sessionId, x.code, 'a');
    const { request } = await send(s, { lines: [{ ...pork(), qty: 2 }] });
    const done = await confirm(request.id);
    expect(done.wrote).toBe(true);
    const lines = await linesOf(x.sessionId);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ kind: 'item', name: 'Pork belly', qty: 2, unit_price: '250.00', added_by: f.counterId }) // the request held no price: this is the menu's own;
    expect(lines[0]!.id).toBe(done.lineIds[0]);
    const [row] = await sql<{ status: string; decided_by: string; confirmed_line_ids: string[] }[]>`select status, decided_by, confirmed_line_ids from diner_order_requests where id = ${request.id}`;
    expect(row).toMatchObject({ status: 'confirmed', decided_by: f.counterId, confirmed_line_ids: done.lineIds });
    expect((await confirm(request.id)).wrote, 'retry').toBe(false);
    expect(await linesOf(x.sessionId)).toHaveLength(1);
    const [a] = await sql<{ n: number }[]>`select count(*)::int n from audit_log where action = 'pos.diner_request_confirmed' and entity_id = ${request.id}`;
    expect(a!.n).toBe(1);
    const mine = await withDinerPrincipal(f.orgId, (tx) => listDinerRequests(tx, acc(s)));
    expect(mine.find((r) => r.id === request.id)!.status, 'the phone reads Confirmed').toBe('confirmed');
  });

  it('✅ a refill confirm goes through requestRefill: a free refill line [kills: ruling 1 refill path]', async () => {
    await setTimings(0, 1, 1);
    const { request } = await send(tp2, { kind: 'refill', lines: [rice()] });
    const done = await confirm(request.id, f.kitchen);
    expect(done.wrote).toBe(true);
    const [l] = (await linesOf(tp2.sessionId)).filter((x) => x.kind === 'refill');
    expect(l).toMatchObject({ kind: 'refill', qty: 1, unit_price: '0.00', added_by: f.kitchenId });
  });

  it('✗ a voided (or paid) table cannot be confirmed; the request is expired on the next read [kills: ruling 6 table close, confirm of a paid table]', async () => {
    const x = await openTable();
    const s = await join(x.sessionId, x.code, 'a');
    const { request } = await send(s, { lines: [pork()] });
    await sql`update table_sessions set status = 'voided', voided_by = ${f.counterId}, void_reason = 'test', voided_at_device = now() where id = ${x.sessionId}`;
    await expect(confirm(request.id)).rejects.toMatchObject({ userMessage: expect.stringMatching(/voided/) });
    expect(await linesOf(x.sessionId)).toEqual([]);
    await asOrg(f.orgId, (tx) => listDinerRequestsForPos(tx, f.counter, { storeId: f.storeId, pairingId: f.pairingId }));
    const [row] = await sql<{ status: string }[]>`select status from diner_order_requests where id = ${request.id}`;
    expect(row!.status).toBe('expired');
  });

  it('✗ a POS rule that refuses a line (sold out since the request) leaves nothing written and the request pending [kills: confirm is atomic]', async () => {
    const x = await openTable();
    const s = await join(x.sessionId, x.code, 'a');
    const { request } = await send(s, { lines: [{ variantId: f.menu.cola.variantId, qty: 1 }, pork()] });
    const [mark] = await sql<{ id: string }[]>`insert into menu_sold_out (org_id, store_id, menu_item_id, variant_id, business_date, set_by_person_id) values (${f.orgId}, ${f.storeId}, ${f.menu.pork.itemId}, null, ${await businessDate()}, ${f.counterId}) returning id`;
    await expect(confirm(request.id)).rejects.toMatchObject({ userMessage: expect.stringMatching(/sold out/) });
    expect(await linesOf(x.sessionId)).toEqual([]);
    expect((await sql<{ status: string }[]>`select status from diner_order_requests where id = ${request.id}`)[0]!.status).toBe('pending');
    await sql`update menu_sold_out set cleared_at = now(), cleared_by_person_id = ${f.counterId} where id = ${mark!.id}`;
  });
});

describe('T-723 decline and expiry', () => {
  it('✅ decline stores the reason the phone reads; declined cannot then be confirmed; a confirmed one cannot be declined [kills: ruling 5 decline, ruling 7 status]', async () => {
    const x = await openTable();
    const s = await join(x.sessionId, x.code, 'a');
    const { request } = await send(s, { lines: [pork()] });
    const decline = (requestId: string, reason: string) => asOrg(f.orgId, (tx) => declineDinerRequest(tx, f.counter, { storeId: f.storeId, pairingId: f.pairingId, requestId, reason }));
    await expect(decline(request.id, 'x')).rejects.toBeInstanceOf(RefusalError);
    expect((await decline(request.id, 'Out of pork belly')).wrote).toBe(true);
    expect((await decline(request.id, 'Out of pork belly')).wrote, 'a second decline is a no-op').toBe(false);
    const mine = (await withDinerPrincipal(f.orgId, (tx) => listDinerRequests(tx, acc(s)))).find((r) => r.id === request.id)!;
    expect(mine).toMatchObject({ status: 'declined', declineReason: 'Out of pork belly' });
    await expect(confirm(request.id)).rejects.toMatchObject({ userMessage: expect.stringMatching(/already declined/) });
    const y = await send(s, { lines: [pork()] });
    await confirm(y.request.id);
    await expect(decline(y.request.id, 'Changed my mind')).rejects.toMatchObject({ userMessage: expect.stringMatching(/already confirmed/) });
  });

  it('✅ a request past customer.request_expiry_minutes reads Expired on the phone, drops from the queue and cannot be confirmed [kills: ruling 6 expiry]', async () => {
    const x = await openTable();
    const s = await join(x.sessionId, x.code, 'a');
    await setRule('customer.request_expiry_minutes', '7');
    const { request } = await send(s, { lines: [pork()] });
    const [life] = await sql<{ m: number }[]>`select round(extract(epoch from (expires_at - created_at)) / 60)::int m from diner_order_requests where id = ${request.id}`;
    expect(life!.m, 'the life comes from the business rule').toBe(7);
    const queued = await asOrg(f.orgId, (tx) => listDinerRequestsForPos(tx, f.counter, { storeId: f.storeId, pairingId: f.pairingId, sessionId: x.sessionId }));
    expect(queued.map((q) => q.id)).toEqual([request.id]);
    expect(queued[0]).toMatchObject({ kind: 'addon', lines: [expect.objectContaining({ name: 'Pork belly', qty: 1 })] });
    await sql`update diner_order_requests set created_at = now() - interval '30 minutes', expires_at = now() - interval '1 minute' where id = ${request.id}`;
    expect((await withDinerPrincipal(f.orgId, (tx) => listDinerRequests(tx, acc(s)))).find((r) => r.id === request.id)!.status, 'the clock alone makes the phone say Expired').toBe('expired');
    await expect(confirm(request.id)).rejects.toMatchObject({ userMessage: expect.stringMatching(/ran out of time/) });
    expect(await asOrg(f.orgId, (tx) => listDinerRequestsForPos(tx, f.counter, { storeId: f.storeId, pairingId: f.pairingId, sessionId: x.sessionId }))).toEqual([]);
    expect((await sql<{ status: string }[]>`select status from diner_order_requests where id = ${request.id}`)[0]!.status).toBe('expired');
    await setRule('customer.request_expiry_minutes', '15');
  });

  it('✅ the floor badge counts waiting requests per table [kills: ruling 5 badge]', async () => {
    const x = await openTable();
    const s = await join(x.sessionId, x.code, 'a');
    await send(s, { lines: [pork()] });
    await send(s, { lines: [pork()] });
    const counts = await asOrg(f.orgId, (tx) => dinerRequestCounts(tx, f.counter, { storeId: f.storeId }));
    expect(counts[x.sessionId]).toBe(2);
  });

  it('✗ a diner may have only customer.max_pending_requests waiting [kills: one phone flooding the queue]', async () => {
    const x = await openTable();
    const s = await join(x.sessionId, x.code, 'a');
    await setRule('customer.max_pending_requests', '2');
    await send(s, { lines: [pork()] });
    await send(s, { lines: [pork()] });
    expect((await refused(send(s, { lines: [pork()] }))).userMessage).toMatch(/already have 2 orders waiting/);
    await setRule('customer.max_pending_requests', '5');
  });

  it('✗ four sends at the same moment from one phone at limit-1: exactly one lands, the rest get the waiting sentence [kills: race between the pending count and the insert]', async () => {
    const x = await openTable();
    const s = await join(x.sessionId, x.code, 'a');
    await setRule('customer.max_pending_requests', '2');
    await send(s, { lines: [pork()] });
    await warmPool();
    const results = await Promise.allSettled([1, 2, 3, 4].map(() => send(s, { lines: [pork()] })));
    const no = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(results.filter((r) => r.status === 'fulfilled'), 'exactly one lands').toHaveLength(1);
    expect(no).toHaveLength(3);
    expect((no[0]!.reason as DinerRefusal).userMessage).toMatch(/already have 2 orders waiting/);
    expect((await sql`select 1 from diner_order_requests where participant_id = ${s.participantId} and status = 'pending'`).length, 'never more than the limit').toBe(2);
    await setRule('customer.max_pending_requests', '5');
  });

  it('✗ four refills of the same meat at the same moment from one phone: one lands, the rest are "already waiting" [kills: race on the same-meat check]', async () => {
    const x = await openTable({ package: true });
    const s = await join(x.sessionId, x.code, 'a');
    await setTimings(0, 1, 1);
    await warmPool();
    const results = await Promise.allSettled([1, 2, 3, 4].map(() => send(s, { kind: 'refill', lines: [rice()] })));
    const no = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(results.filter((r) => r.status === 'fulfilled'), 'exactly one lands').toHaveLength(1);
    expect(no).toHaveLength(3);
    expect((no[0]!.reason as DinerRefusal).userMessage).toMatch(/already waiting/);
    expect((await sql`select 1 from diner_order_requests where participant_id = ${s.participantId} and kind = 'refill'`).length).toBe(1);
  });
});

describe('T-723 who sees what (RLS and capabilities)', () => {
  it('✗ the pacing view shows a phone only its OWN table: another table\'s package and refill lines are invisible [kills: diner_session_pacing filtered by org only]', async () => {
    const a = await openTable({ package: true });
    const b = await openTable({ package: true });
    const pa = await join(a.sessionId, a.code, 'a');
    const view = (bound: string, sessionId: string) =>
      withDinerPrincipal(f.orgId, async (tx) => {
        await tx.execute(`select set_config('app.diner_participant', '${bound}', true)` as never);
        return ((await tx.execute(`select 1 from diner_session_pacing where session_id = '${sessionId}'` as never)) as unknown as unknown[]).length;
      });
    expect(await view(pa.participantId, a.sessionId), 'its own table').toBeGreaterThan(0);
    expect(await view(pa.participantId, b.sessionId), 'another table in the same store').toBe(0);
    const unbound = await withDinerPrincipal(f.orgId, async (tx) => ((await tx.execute('select 1 from diner_session_pacing' as never)) as unknown as unknown[]).length);
    expect(unbound, 'no participant bound = nothing').toBe(0);
  });

  it('✗ a phone reads only its own requests; another phone of the same table cannot see them [kills: RLS own participant]', async () => {
    const x = await openTable();
    const a = await join(x.sessionId, x.code, 'a');
    const b = await join(x.sessionId, x.code, 'b');
    const { request } = await send(a, { lines: [pork()] });
    expect((await withDinerPrincipal(f.orgId, (tx) => listDinerRequests(tx, acc(b)))).map((r) => r.id)).toEqual([]);
    expect((await withDinerPrincipal(f.orgId, (tx) => listDinerRequests(tx, acc(a)))).map((r) => r.id)).toEqual([request.id]);
    // below the domain: with NO participant bound the diner role sees nothing; bound to B it still does not see A's row
    const unbound = await withDinerPrincipal(f.orgId, async (tx) => ((await tx.execute('select id from diner_order_requests' as never)) as unknown as unknown[]).length);
    expect(unbound).toBe(0);
    const asB = await withDinerPrincipal(f.orgId, async (tx) => {
      await tx.execute(`select set_config('app.diner_participant', '${b.participantId}', true)` as never);
      return ((await tx.execute('select id from diner_order_requests' as never)) as unknown as unknown[]).length;
    });
    expect(asB).toBe(0);
  });

  it('✗ the diner role cannot write a decision, delete, insert for someone else or insert as confirmed [kills: diner cannot confirm]', async () => {
    const x = await openTable();
    const a = await join(x.sessionId, x.code, 'a');
    const b = await join(x.sessionId, x.code, 'b');
    const { request } = await send(a, { lines: [pork()] });
    const as = (participantId: string, statement: string) =>
      withDinerPrincipal(f.orgId, async (tx) => {
        await tx.execute(`select set_config('app.diner_participant', '${participantId}', true)` as never);
        await tx.execute(statement as never);
      });
    await expect(as(a.participantId, `update diner_order_requests set status = 'confirmed' where id = '${request.id}'`)).rejects.toThrow();
    await expect(as(a.participantId, `delete from diner_order_requests where id = '${request.id}'`)).rejects.toThrow();
    const ins = (participant: string, status: string) =>
      as(a.participantId, `insert into diner_order_requests (org_id, store_id, session_id, participant_id, kind, status, lines, expires_at) values ('${f.orgId}', '${f.storeId}', '${x.sessionId}', '${participant}', 'addon', '${status}', '[{}]'::jsonb, now() + interval '5 minutes')`);
    await expect(ins(b.participantId, 'pending'), 'for another participant').rejects.toThrow();
    await expect(ins(a.participantId, 'confirmed'), 'born confirmed').rejects.toThrow();
  });

  it('✗ a person with neither record_sale nor request_pos_refill cannot list, confirm or decline; a server (request_pos_refill only) can [kills: ruling 5 capability = addLines/requestRefill]', async () => {
    const x = await openTable();
    const s = await join(x.sessionId, x.code, 'a');
    const { request } = await send(s, { lines: [pork()] });
    const nobodyId = await makeStaff({ orgId: f.orgId, storeId: f.storeId, adminId: f.adminId }, 'Nina Nobody', ['serve_pos_ticket']);
    const nobody = { personId: nobodyId, orgId: f.orgId };
    await expect(confirm(request.id, nobody)).rejects.toBeInstanceOf(AuthorizationError);
    await expect(asOrg(f.orgId, (tx) => declineDinerRequest(tx, nobody, { storeId: f.storeId, pairingId: f.pairingId, requestId: request.id, reason: 'no way' }))).rejects.toBeInstanceOf(AuthorizationError);
    await expect(asOrg(f.orgId, (tx) => listDinerRequestsForPos(tx, nobody, { storeId: f.storeId, pairingId: f.pairingId }))).rejects.toBeInstanceOf(AuthorizationError);
    await expect(asOrg(f.orgId, (tx) => dinerRequestCounts(tx, nobody, { storeId: f.storeId }))).rejects.toBeInstanceOf(AuthorizationError);
    const server = await makeServer0240(f);
    expect((await confirm(request.id, server)).wrote, 'a server may add add-ons from the phone').toBe(true);
    const [l] = await linesOf(x.sessionId);
    expect(l).toMatchObject({ added_by: server.personId });
  });
});
