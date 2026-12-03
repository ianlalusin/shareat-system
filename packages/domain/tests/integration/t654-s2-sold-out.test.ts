/**
 * T-654 S2 - "Sold out today" against real Postgres (migration 0297).
 *
 * MUTANTS (each goes red): the sold-out check removed from `addLines` (the server-refuses test); the same from `requestRefill` (the refill-pill test); `bumpStateVersion` removed from
 * mark or clear (the state-version test); `businessDate` taken as a fixed string instead of the store's day (the tomorrow test); the partial unique index dropped (the one-active-row test);
 * `authorize(... 'record_sale', { storeId })` removed (the other-store test); the drafter tool reading the store from the model's arguments (the drafter-tool test); an isSoldOut that
 * lets a mark on one size grey the whole item (the size test).
 */
import { afterAll, describe, expect, it } from 'vitest';
import { AuthorizationError } from '@shareat/auth';
import { RefusalError } from '@shareat/db';
import { addLines, clearSoldOut, clearSoldOutForRow, isSoldOut, listSoldOutToday, markSoldOut, openStand, requestRefill, soldOutToday } from '../../src/pos';
import { applyPosEvents } from '../../src/pos/inbox';
import { buildPosSnapshot, readPosState } from '../../src/pos/snapshot';
import { toBusinessDate } from '@shareat/core/datetime';
import { answerSocialTool } from '../../src/social/drafter-tools';
import { insRule } from '../../../db/tests/integration/_fixtures/t401-menu';
import { asOrg, closeAll, DAY, ev, fixture, makeServer0240, newStand, nowIso, RATES, signedIn, sql, standOpenedPayload, uuid, type Fx } from './_fixtures/t525-pos';

afterAll(closeAll);

async function openTable(f: Fx) {
  const stand = await newStand(f);
  const sessionId = uuid();
  const base = { storeId: f.storeId, pairingId: f.pairingId };
  await asOrg(f.orgId, async (tx) => {
    await openStand(tx, f.counter, { ...base, sessionId, mode: 'dine_in', standId: stand.id, headsCashier: 2, openedAtDevice: nowIso() });
    await addLines(tx, f.counter, { ...base, sessionId, lines: [{ lineId: uuid(), menuItemId: f.menu.unli.itemId, variantId: f.menu.unli.variantId, qty: 2, addedAtDevice: nowIso() }] });
  });
  return sessionId;
}
const add = (f: Fx, sessionId: string, item: { itemId: string; variantId: string }) =>
  asOrg(f.orgId, (tx) =>
    addLines(tx, f.counter, { storeId: f.storeId, pairingId: f.pairingId, sessionId, lines: [{ lineId: uuid(), menuItemId: item.itemId, variantId: item.variantId, qty: 1, addedAtDevice: nowIso() }] }),
  );
/** `size: true` marks the item's `variantId` only; otherwise the WHOLE item is marked (the fixture's items carry a variantId, which must not turn a whole-item mark into a size mark). */
type Target = { itemId: string; variantId?: string | null; size?: true };
const mark = (f: Fx, item: Target, who: Fx['counter'] = f.counter, storeId = f.storeId, deps: typeof RATES & { now?: () => Date } = RATES) =>
  asOrg(f.orgId, (tx) => markSoldOut(tx, who, { storeId, menuItemId: item.itemId, variantId: item.size ? (item.variantId ?? null) : null }, deps));
const clear = (f: Fx, item: Target, who: Fx['counter'] = f.counter, storeId = f.storeId) =>
  asOrg(f.orgId, (tx) => clearSoldOut(tx, who, { storeId, menuItemId: item.itemId, variantId: item.size ? (item.variantId ?? null) : null }, RATES));
const rows = (f: Fx) => sql<{ id: string; business_date: string; cleared_at: Date | null; variant_id: string | null }[]>`select id, business_date::text, cleared_at, variant_id from menu_sold_out where org_id = ${f.orgId} order by set_at, id`;
const stateVersion = async (f: Fx): Promise<number> => Number((await sql<{ v: string }[]>`select state_version::text as v from pos_stores where org_id = ${f.orgId} and store_id = ${f.storeId}`)[0]!.v);

describe('T-672 S4 - clearing from a size row on the Items tab', () => {
  it('a WHOLE-item mark shown on a size row is cleared from that row; clearing again says nothing was marked [kills: the row clearing only its own size, so "Available again" lied and the item stayed sold out]', async () => {
    const f = await fixture();
    await mark(f, f.menu.pork); // the whole item
    const sizeInput = { storeId: f.storeId, menuItemId: f.menu.pork.itemId, variantId: f.menu.pork.variantId };
    const first = await asOrg(f.orgId, (tx) => clearSoldOutForRow(tx, f.counter, sizeInput, RATES));
    expect(first.wrote).toBe(true);
    expect((await rows(f)).every((r) => r.cleared_at !== null)).toBe(true);
    const again = await asOrg(f.orgId, (tx) => clearSoldOutForRow(tx, f.counter, sizeInput, RATES));
    expect(again.wrote).toBe(false);
  });
  it('a mark on this size alone is still cleared [kills: a size mark the row cannot clear]', async () => {
    const f = await fixture();
    await mark(f, { itemId: f.menu.pork.itemId, variantId: f.menu.pork.variantId, size: true });
    const r = await asOrg(f.orgId, (tx) => clearSoldOutForRow(tx, f.counter, { storeId: f.storeId, menuItemId: f.menu.pork.itemId, variantId: f.menu.pork.variantId }, RATES));
    expect(r.wrote).toBe(true);
  });
});

describe('T-654 S2 - the marks: one per day, only for their day', () => {
  it('marking twice writes ONE active row; the database refuses a second active row for the same store, item, size and day; clearing allows a fresh mark [kills: a day with two active rows]', async () => {
    const f = await fixture();
    const first = await mark(f, f.menu.pork);
    expect(first.wrote).toBe(true);
    expect((await mark(f, f.menu.pork)).wrote).toBe(false);
    expect(await rows(f)).toHaveLength(1);
    // the partial unique index itself, with a raw insert of the whole-item twin
    await expect(
      sql`insert into menu_sold_out (org_id, store_id, menu_item_id, variant_id, business_date, set_by_person_id) values (${f.orgId}, ${f.storeId}, ${f.menu.pork.itemId}, ${null}, ${first.businessDate}, ${f.counterId})`,
    ).rejects.toMatchObject({ code: '23505' });
    // a size and the whole item are different keys
    expect((await mark(f, { itemId: f.menu.pork.itemId, variantId: f.menu.pork.variantId, size: true })).wrote).toBe(true);
    expect((await clear(f, f.menu.pork)).wrote).toBe(true);
    expect((await clear(f, f.menu.pork)).wrote).toBe(false); // nothing left to clear
    expect((await mark(f, f.menu.pork)).wrote).toBe(true); // available again, then sold out again: a new row
    const all = await rows(f);
    expect(all).toHaveLength(3);
    expect(all.filter((r) => r.cleared_at === null)).toHaveLength(2);
  });

  it('yesterday\'s mark does not block today, and tomorrow is available with no row and nothing cleared [kills: a mark that outlives its business day]', async () => {
    const f = await fixture();
    const today = (await asOrg(f.orgId, (tx) => soldOutToday(tx, f.orgId, f.storeId, RATES))).businessDate;
    const yesterday = new Date(`${today}T00:00:00Z`);
    yesterday.setUTCDate(yesterday.getUTCDate() - 1);
    await sql`insert into menu_sold_out (org_id, store_id, menu_item_id, variant_id, business_date, set_by_person_id) values (${f.orgId}, ${f.storeId}, ${f.menu.pork.itemId}, ${null}, ${yesterday.toISOString().slice(0, 10)}, ${f.counterId})`;
    // yesterday's active row is invisible today ...
    expect((await asOrg(f.orgId, (tx) => soldOutToday(tx, f.orgId, f.storeId, RATES))).marks).toEqual([]);
    // ... and does not stop today's mark
    expect((await mark(f, f.menu.pork)).wrote).toBe(true);
    expect((await asOrg(f.orgId, (tx) => soldOutToday(tx, f.orgId, f.storeId, RATES))).marks).toEqual([{ menuItemId: f.menu.pork.itemId, variantId: null }]);
    // two days on: no row for that day, so it is on sale again with nothing done
    const later = { ...RATES, now: () => new Date(Date.now() + 2 * DAY) };
    expect((await asOrg(f.orgId, (tx) => soldOutToday(tx, f.orgId, f.storeId, later))).marks).toEqual([]);
  });

  it('isSoldOut: a mark on the whole item greys every size; a mark on one size greys only that size [kills: one size greying the whole item]', () => {
    const whole = [{ menuItemId: 'i1', variantId: null }];
    const size = [{ menuItemId: 'i1', variantId: 'v1' }];
    expect(isSoldOut(whole, 'i1', 'v1')).toBe(true);
    expect(isSoldOut(whole, 'i1', 'v2')).toBe(true);
    expect(isSoldOut(whole, 'i2', 'v9')).toBe(false);
    expect(isSoldOut(size, 'i1', 'v1')).toBe(true);
    expect(isSoldOut(size, 'i1', 'v2')).toBe(false);
    expect(isSoldOut(size, 'i1', null)).toBe(false);
    expect(isSoldOut([], 'i1', 'v1')).toBe(false);
  });
});

describe('T-654 S2 - the server refuses a sold-out item', () => {
  it('addLines refuses a whole item marked sold out, in a plain sentence, and takes it again after Available again; another item is untouched [kills: a check that only the tablet makes]', async () => {
    const f = await fixture();
    const sessionId = await openTable(f);
    await mark(f, f.menu.pork);
    const err = await add(f, sessionId, f.menu.pork).then(() => null, (e: unknown) => e);
    expect(err instanceof RefusalError).toBe(true);
    expect((err as RefusalError).userMessage).toBe('Pork belly is sold out today.');
    await add(f, sessionId, f.menu.cola); // not marked: sells
    await clear(f, f.menu.pork);
    await add(f, sessionId, f.menu.pork); // available again
  });

  it('a mark on one SIZE refuses that size only [kills: a size mark that blocks the other sizes]', async () => {
    const f = await fixture();
    const sessionId = await openTable(f);
    // a second size of pork, on sale at the store
    const [v2] = await sql<{ id: string }[]>`
      insert into menu_item_variants (org_id, menu_item_id, label, is_default, created_by) values (${f.orgId}, ${f.menu.pork.itemId}, 'Large', false, ${f.managerId}) returning id`;
    await insRule(f, v2!.id);
    await sql`insert into menu_offers (org_id, store_id, variant_id, channel, daypart_id, amount, bundle_heads, extra_head_amount, withdrawn, created_by) values (${f.orgId}, ${f.storeId}, ${v2!.id}, 'store', ${null}, '320.00', ${null}, ${null}, false, ${f.managerId})`;
    await sql`select pg_sleep(0.01)`;
    await mark(f, { itemId: f.menu.pork.itemId, variantId: v2!.id, size: true });
    const large = await add(f, sessionId, { itemId: f.menu.pork.itemId, variantId: v2!.id }).then(() => null, (e: unknown) => e);
    expect(large instanceof RefusalError && large.userMessage).toBe('Pork belly is sold out today.');
    await add(f, sessionId, f.menu.pork); // the default size still sells
  });

  it('requestRefill refuses a meat marked sold out (the "may pork po" case), and takes it again once it is back [kills: refill pills that stay open]', async () => {
    const f = await fixture();
    const server = await makeServer0240(f);
    const sessionId = await openTable(f);
    await mark(f, f.menu.refillRice);
    const ask = () =>
      asOrg(f.orgId, (tx) => requestRefill(tx, server, { storeId: f.storeId, pairingId: null, sessionId, lines: [{ lineId: uuid(), menuItemId: f.menu.refillRice.itemId, qty: 1, addedAtDevice: nowIso() }] }));
    const err = await ask().then(() => null, (e: unknown) => e);
    expect(err instanceof RefusalError && err.userMessage).toBe('Rice refill is sold out today.');
    await clear(f, f.menu.refillRice);
    expect((await ask()).wrote).toBe(true);
  });
});

describe('T-654 S2 - every tablet greys it within one poll', () => {
  it('marking and clearing each bump state_version once; a repeat that changes nothing bumps nothing; the snapshot carries the marks for an offline tablet [kills: a mark the poll never notices]', async () => {
    const f = await fixture();
    const v0 = await stateVersion(f);
    await mark(f, f.menu.pork);
    expect(await stateVersion(f)).toBe(v0 + 1);
    await mark(f, f.menu.pork); // already marked: nothing written, nothing bumped
    expect(await stateVersion(f)).toBe(v0 + 1);
    const snap = await asOrg(f.orgId, (tx) => buildPosSnapshot(tx, { pairing: { pairingId: f.pairingId, orgId: f.orgId, storeId: f.storeId } }, RATES));
    expect(snap.body.soldOut).toEqual([{ menuItemId: f.menu.pork.itemId, variantId: null }]);
    await clear(f, f.menu.pork);
    expect(await stateVersion(f)).toBe(v0 + 2);
    await clear(f, f.menu.pork);
    expect(await stateVersion(f)).toBe(v0 + 2);
    const after = await asOrg(f.orgId, (tx) => buildPosSnapshot(tx, { pairing: { pairingId: f.pairingId, orgId: f.orgId, storeId: f.storeId } }, RATES));
    expect(after.body.soldOut).toEqual([]);
  });
});

describe('T-654 S2 - who may, and what is written', () => {
  it('only a person who sells AT THAT STORE may mark or clear: a manager of another store, a kitchen person with no record_sale, and another organisation are refused [kills: a store taken on trust]', async () => {
    const f = await fixture();
    await expect(mark(f, f.menu.pork, f.managerOther)).rejects.toBeInstanceOf(AuthorizationError);
    await expect(mark(f, f.menu.pork, f.kitchen)).rejects.toBeInstanceOf(AuthorizationError);
    expect(await rows(f)).toHaveLength(0);
    // the manager of the store, and the admin, may
    expect((await mark(f, f.menu.pork, f.manager)).wrote).toBe(true);
    await expect(clear(f, f.menu.pork, f.managerOther)).rejects.toBeInstanceOf(AuthorizationError);
    expect((await clear(f, f.menu.pork, f.admin)).wrote).toBe(true);
    // a store of another organisation does not exist for this actor
    const other = await fixture();
    await expect(asOrg(f.orgId, (tx) => markSoldOut(tx, f.counter, { storeId: other.storeId, menuItemId: f.menu.pork.itemId }, RATES))).rejects.toBeInstanceOf(AuthorizationError);
  });

  it('refuses an item of another organisation and a size that is not the item\'s [kills: a mark naming a foreign record]', async () => {
    const f = await fixture();
    const other = await fixture();
    await expect(mark(f, other.menu.pork)).rejects.toBeInstanceOf(RefusalError);
    const err = await mark(f, { itemId: f.menu.pork.itemId, variantId: f.menu.cola.variantId, size: true }).then(() => null, (e: unknown) => e);
    expect(err instanceof RefusalError && err.userMessage).toMatch(/does not belong/);
    expect(await rows(f)).toHaveLength(0);
  });

  it('audits each change against its own row with ids and the item name, and nothing about a person [kills: an unaudited mark]', async () => {
    const f = await fixture();
    await mark(f, f.menu.pork);
    await clear(f, f.menu.pork);
    const aud = await sql<{ action: string; after: unknown; before: unknown; store_id: string | null }[]>`select action, after, before, store_id from audit_log where org_id = ${f.orgId} and action like 'menu.sold_out_%' order by occurred_at, id`;
    expect(aud.map((a) => a.action)).toEqual(['menu.sold_out_set', 'menu.sold_out_cleared']);
    expect(aud.every((a) => a.store_id === f.storeId)).toBe(true);
    expect(JSON.stringify(aud[0]!.after)).toContain('Pork belly');
    const [setRow] = await sql<{ set_by_person_id: string }[]>`select set_by_person_id from menu_sold_out where org_id = ${f.orgId}`;
    expect(setRow!.set_by_person_id).toBe(f.counterId);
  });

  it('the ERP list for a store names today\'s marks, and needs the right to sell there [kills: a list another store\'s manager can read]', async () => {
    const f = await fixture();
    await mark(f, f.menu.pork);
    const list = await asOrg(f.orgId, (tx) => listSoldOutToday(tx, f.manager, { storeId: f.storeId }, RATES));
    expect(list.map((l) => l.itemName)).toEqual(['Pork belly']);
    await expect(asOrg(f.orgId, (tx) => listSoldOutToday(tx, f.managerOther, { storeId: f.storeId }, RATES))).rejects.toBeInstanceOf(AuthorizationError);
  });
});

describe('T-654 S2 - the drafter tool', () => {
  it('soldOutToday returns only the CHANNEL\'s store, whatever the model asks, as names with no stock figure [kills: a tool store taken from the model]', async () => {
    const f = await fixture();
    await mark(f, f.menu.pork); // store A
    const run = <T,>(fn: Parameters<typeof asOrg<T>>[1]) => asOrg(f.orgId, fn);
    const call = (storeId: string, args: Record<string, unknown> = {}) => answerSocialTool(run, { orgId: f.orgId, storeId }, { id: 'c1', name: 'soldOutToday', args });
    const a = await call(f.storeId, { storeId: f.store2Id });
    expect(a).toContain('Pork belly (all sizes)');
    expect(a).not.toMatch(/on hand|left|stock|\d+ (pcs|kg|piece)/i);
    // store B has nothing marked: asking for A's store through the arguments changes nothing
    const b = await call(f.store2Id, { storeId: f.storeId, orgId: f.orgId });
    expect(b).toBe('Nothing is marked sold out today at this store.');
    // clearing it empties A's answer
    await clear(f, f.menu.pork);
    expect(await call(f.storeId)).toBe('Nothing is marked sold out today at this store.');
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------
// PR #400 POS audit fixes. MUTANTS (each goes red): `soldOutToday` called without the line's own time (the replay test: an offline sale made before the mark is refused); the
// `set_at <= at` filter removed or inverted (the replay-after-mark test); the refill path left on the server's now; `ON CONFLICT DO NOTHING` replaced by a plain insert (the race test);
// `soldOutDate` / `soldOutBusinessDate` not sent (the date test).
// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------
describe('T-654 S2 audit: a sale is judged by what was marked when it was made', () => {
  // Device times are seconds after the fixture was made (the menu is read as-of the event's time, so no event may predate the fixture); the mark's set_at is moved to +5 s by hand.
  const SEC = 1000;
  const markedAt = async (f: Fx, item: Target, at: Date) => {
    await mark(f, item, f.counter, f.storeId, { ...RATES, now: () => at });
    await sql`update menu_sold_out set set_at = ${at.toISOString()}::timestamptz where org_id = ${f.orgId} and menu_item_id = ${item.itemId} and cleared_at is null`;
  };
  const linesEvent = (f: Fx, seq: number, sessionId: string, item: { itemId: string; variantId: string }, at: Date) =>
    ev(seq, 'lines.added', f.counterId, { sessionId, lines: [{ lineId: uuid(), menuItemId: item.itemId, variantId: item.variantId, qty: 1, addedAtDevice: at.toISOString() }] }, at);
  const open = (f: Fx, seq: number, sessionId: string, at: Date) => ev(seq, 'stand.opened', f.counterId, { ...standOpenedPayload(sessionId, f.stand7), openedAtDevice: at.toISOString() }, at);

  it('through the inbox: a sale made BEFORE the mark while offline, replayed after it, is ACCEPTED; a sale made after the mark is refused [kills: a late replay judged by the server\'s now]', async () => {
    const f = await fixture();
    const t0 = Date.now();
    const at = (sec: number) => new Date(t0 + sec * SEC);
    await signedIn(f, f.counterId); // the person check of the inbox: a PIN sign-in on this tablet
    await markedAt(f, f.menu.pork, at(5)); // marked 5 s in
    const replayAt = { ...RATES, now: () => at(10) }; // the tablet reaches the server 10 s in, after the mark
    const sessionId = uuid();
    const out = await applyPosEvents({ pairing: { pairingId: f.pairingId, orgId: f.orgId, storeId: f.storeId }, events: [open(f, 1, sessionId, at(1)), linesEvent(f, 2, sessionId, f.menu.pork, at(2))] }, replayAt);
    expect(out.results.map((r) => r.status), JSON.stringify(out.results)).toEqual(['applied', 'applied']);
    // a sale 8 s in, after the 5 s mark: refused, in the plain sentence, and kept for a manager
    const after = await applyPosEvents({ pairing: { pairingId: f.pairingId, orgId: f.orgId, storeId: f.storeId }, events: [linesEvent(f, 3, sessionId, f.menu.pork, at(8))] }, replayAt);
    expect(after.results.map((r) => r.status)).toEqual(['quarantined']);
    expect(after.results[0]!.error).toContain('Pork belly is sold out today.');
  });

  it('addLines judges each line by its own device time; another item never marked is untouched [kills: soldOutToday without the line\'s time]', async () => {
    const f = await fixture();
    const t0 = Date.now();
    const at = (sec: number) => new Date(t0 + sec * SEC);
    await markedAt(f, f.menu.pork, at(5));
    const sessionId = await openTable(f);
    const base = { storeId: f.storeId, pairingId: f.pairingId, sessionId };
    const lineAt = (item: { itemId: string; variantId: string }, when: Date) => ({ lineId: uuid(), menuItemId: item.itemId, variantId: item.variantId, qty: 1, addedAtDevice: when.toISOString() });
    await asOrg(f.orgId, (tx) => addLines(tx, f.counter, { ...base, lines: [lineAt(f.menu.pork, at(2))] })); // before the mark: lands
    const refused = await asOrg(f.orgId, (tx) => addLines(tx, f.counter, { ...base, lines: [lineAt(f.menu.pork, at(8))] })).then(() => null, (e: unknown) => e);
    expect(refused instanceof RefusalError && refused.userMessage).toBe('Pork belly is sold out today.');
    await asOrg(f.orgId, (tx) => addLines(tx, f.counter, { ...base, lines: [lineAt(f.menu.cola, at(8))] }));
  });

  it('soldOutToday(at) reads the business day OF that moment, not the day the server happens to be on when it is asked [kills: the date taken from the server now]', async () => {
    const f = await fixture();
    const t0 = Date.now();
    await markedAt(f, f.menu.pork, new Date(t0 + 5000));
    const twoDaysOn = { ...RATES, now: () => new Date(t0 + 2 * DAY) };
    const own = await asOrg(f.orgId, (tx) => soldOutToday(tx, f.orgId, f.storeId, twoDaysOn, new Date(t0 + 10_000)));
    expect(own.marks).toEqual([{ menuItemId: f.menu.pork.itemId, variantId: null }]);
    // asked for "today" two days on: a different business day, nothing marked
    expect((await asOrg(f.orgId, (tx) => soldOutToday(tx, f.orgId, f.storeId, twoDaysOn))).marks).toEqual([]);
  });

  it('requestRefill is judged at the request\'s own time too [kills: the refill path left on the server\'s now]', async () => {
    const f = await fixture();
    const t0 = Date.now();
    const at = (sec: number) => new Date(t0 + sec * SEC);
    const server = await makeServer0240(f);
    const sessionId = await openTable(f);
    await markedAt(f, f.menu.refillRice, at(5));
    const ask = (when: Date) => asOrg(f.orgId, (tx) => requestRefill(tx, server, { storeId: f.storeId, pairingId: null, sessionId, lines: [{ lineId: uuid(), menuItemId: f.menu.refillRice.itemId, qty: 1, addedAtDevice: when.toISOString() }] }));
    expect((await ask(at(2))).wrote).toBe(true); // asked for before the mark
    const err = await ask(at(8)).then(() => null, (e: unknown) => e);
    expect(err instanceof RefusalError && err.userMessage).toBe('Rice refill is sold out today.');
  });
});

describe('T-654 S2 audit: the mark race and the business day on the wire', () => {
  it('two tablets marking the same item at the same moment: one writes, the other is a plain "already marked", never an error [kills: a plain insert that throws 23505]', async () => {
    const f = await fixture();
    const results = await Promise.allSettled([mark(f, f.menu.pork), mark(f, f.menu.pork, f.manager), mark(f, f.menu.pork, f.admin)]);
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled', 'fulfilled']);
    const wrote = results.map((r) => (r as PromiseFulfilledResult<{ wrote: boolean }>).value.wrote);
    expect(wrote.filter(Boolean)).toHaveLength(1);
    expect(await rows(f)).toHaveLength(1);
    const aud = await sql`select id from audit_log where org_id = ${f.orgId} and action = 'menu.sold_out_set'`;
    expect(aud).toHaveLength(1); // the loser audited and bumped nothing
  });

  it('the snapshot and the state poll both say WHICH business day their marks belong to [kills: marks with no date]', async () => {
    const f = await fixture();
    await mark(f, f.menu.pork);
    const today = (await asOrg(f.orgId, (tx) => soldOutToday(tx, f.orgId, f.storeId, RATES))).businessDate;
    const snap = await asOrg(f.orgId, (tx) => buildPosSnapshot(tx, { pairing: { pairingId: f.pairingId, orgId: f.orgId, storeId: f.storeId } }, RATES));
    expect((snap.body as unknown as { soldOutBusinessDate: string }).soldOutBusinessDate).toBe(today);
    const poll = await readPosState(f.counter, { storeId: f.storeId, since: -1 });
    expect(poll.status).toBe('ok');
    if (poll.status !== 'ok') return;
    expect(poll.body.soldOutDate).toBe(today);
    expect(poll.body.soldOut).toEqual([{ menuItemId: f.menu.pork.itemId, variantId: null }]);
  });
});
