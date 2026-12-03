import { afterAll, describe, expect, it } from 'vitest';
import { RefusalError } from '@shareat/db';
import { addLines, listRefillableTables, listRefillQueue, openStand, requestRefill, serveLeftoverLines, serveLine } from '../../src/pos';
import { editMenuItem } from '../../src/menu';
import { asOrg, closeAll, fixture, makeServer0240, newStand, nowIso, sql, uuid, type Fx } from './_fixtures/t525-pos';
import { insOptionOffer, insRule, newItem, newOption } from '../../../db/tests/integration/_fixtures/t401-menu';

/**
 * T-670 S1 - refills work like v1: ONE per meat, sides keep a quantity, an optional per-meat note. Spec: C:\shareat\670-spec.md.
 * Ian, 1 Dec 2026: "refills are always 1 per order take out the qty" · "Meats 1, sides keep a quantity". Real PostgreSQL.
 * A SIDE is a refill item with menu_items.refill_is_side (migration 0306); the cap is the business rule pos.refill_side_max (default 20).
 */
afterAll(closeAll);

const DIFFERENT = 'This change was already recorded differently on the till.';
const msg = async (p: Promise<unknown>) => {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err, 'expected a refusal, got success').not.toBeNull();
  expect(err).toBeInstanceOf(RefusalError);
  return (err as RefusalError).userMessage;
};

/** A package table, a "Pork refill" meat (one optional flavour, Bulgogi) and the fixture's "Rice refill" marked a SIDE. */
async function setup(f: Fx) {
  const refill = await newItem(f, 'refill', 'Pork refill');
  await insRule(f, refill.variantId);
  await sql`insert into menu_offers (org_id, store_id, variant_id, channel, daypart_id, amount, bundle_heads, extra_head_amount, withdrawn, created_by)
            values (${f.orgId}, ${f.storeId}, ${refill.variantId}, 'store', ${null}, ${null}, ${null}, ${null}, false, ${f.personId})`;
  await sql`insert into kitchen_routes (org_id, store_id, menu_item_id, station_id, created_by) values (${f.orgId}, ${f.storeId}, ${refill.itemId}, ${f.grill}, ${f.personId})`;
  await sql`insert into menu_package_refills (org_id, package_variant_id, refill_item_id, created_by) values (${f.orgId}, ${f.menu.unli.variantId}, ${refill.itemId}, ${f.personId})`;
  const bulgogi = await newOption(f);
  await insOptionOffer(f, bulgogi.valueId, '0.00');
  await sql`update menu_option_values set name = 'Bulgogi' where id = ${bulgogi.valueId}`;
  await sql`update menu_option_groups set min_selections = 0 where id = ${bulgogi.groupId}`;
  await sql`insert into menu_option_group_links (org_id, option_group_id, menu_item_id, status, created_by) values (${f.orgId}, ${bulgogi.groupId}, ${refill.itemId}, 'active', ${f.personId})`;
  await sql`update menu_items set refill_is_side = true where id = ${f.menu.refillRice.itemId}`;
  await new Promise((r) => setTimeout(r, 60)); // offers start at the DB clock
  const st = await newStand(f);
  const sessionId = uuid();
  const base = { storeId: f.storeId, pairingId: f.pairingId };
  await asOrg(f.orgId, async (tx) => {
    await openStand(tx, f.counter, { ...base, sessionId, mode: 'dine_in', standId: st.id, headsCashier: 2, openedAtDevice: nowIso() });
    await addLines(tx, f.counter, { ...base, sessionId, lines: [{ lineId: uuid(), menuItemId: f.menu.unli.itemId, variantId: f.menu.unli.variantId, qty: 2, addedAtDevice: nowIso() }] });
  });
  // T-670 S4: a refill offers only the flavours its package allows, so the package is linked to the same flavour list (a link with no rows = every flavour on it).
  await sql`insert into menu_option_group_links (org_id, option_group_id, menu_item_id, status, created_by) values (${f.orgId}, ${bulgogi.groupId}, ${f.menu.unli.itemId}, 'active', ${f.personId})`;
  const server = await makeServer0240(f);
  return { refill, bulgogi: bulgogi.valueId, sessionId, server, rice: f.menu.refillRice.itemId };
}

type R = { lineId: string; menuItemId: string; qty: number; addedAtDevice: string; optionValueIds?: string[]; note?: string };
const ask = (f: Fx, s: { sessionId: string; server: Fx['counter'] }, lines: R[]) =>
  asOrg(f.orgId, (tx) => requestRefill(tx, s.server, { storeId: f.storeId, pairingId: null, sessionId: s.sessionId, lines }));
const row = (itemId: string, o: Partial<R> = {}): R => ({ lineId: uuid(), menuItemId: itemId, qty: 1, addedAtDevice: nowIso(), ...o });
const rows = (sessionId: string) =>
  sql<{ name: string; qty: number; note: string | null }[]>`select name, qty, note from table_session_lines where session_id = ${sessionId} and kind = 'refill' order by name`;

describe('T-670 S1 - one per meat, sides keep a quantity', () => {
  it('a meat refill of 2 is refused in plain words, nothing written', async () => {
    const f = await fixture();
    const x = await setup(f);
    expect(await msg(ask(f, x, [row(x.refill.itemId, { qty: 2 })]))).toBe('Pork refill is one refill per request. Ask again for another.');
    expect(await rows(x.sessionId)).toHaveLength(0);
  });

  it('a meat refill of 1 is written, named "Pork refill - Bulgogi" (the flavour after a dash)', async () => {
    const f = await fixture();
    const x = await setup(f);
    expect(await ask(f, x, [row(x.refill.itemId, { optionValueIds: [x.bulgogi] })])).toEqual({ wrote: true });
    expect(await rows(x.sessionId)).toEqual([{ name: 'Pork refill - Bulgogi', qty: 1, note: null }]);
  });

  it('a side keeps its quantity: 3 is written, and the refill queue marks it a side (the kitchen card reads "Rice refill 3")', async () => {
    const f = await fixture();
    const x = await setup(f);
    expect(await ask(f, x, [row(x.rice, { qty: 3 })])).toEqual({ wrote: true });
    expect(await rows(x.sessionId)).toEqual([{ name: 'Rice refill', qty: 3, note: null }]);
    const q = await asOrg(f.orgId, (tx) => listRefillQueue(tx, f.kitchen, { storeId: f.storeId }));
    expect(q.tickets.filter((t) => t.sessionId === x.sessionId).map((t) => [t.name, t.qty, t.isSide])).toEqual([['Rice refill', 3, true]]);
  });

  it('a meat in the queue is not a side', async () => {
    const f = await fixture();
    const x = await setup(f);
    await ask(f, x, [row(x.refill.itemId)]);
    const q = await asOrg(f.orgId, (tx) => listRefillQueue(tx, f.kitchen, { storeId: f.storeId }));
    expect(q.tickets.filter((t) => t.sessionId === x.sessionId).map((t) => t.isSide)).toEqual([false]);
  });

  it('a side is capped by the business rule pos.refill_side_max (default 20): 20 is fine, 21 is refused', async () => {
    const f = await fixture();
    const x = await setup(f);
    expect(await msg(ask(f, x, [row(x.rice, { qty: 21 })]))).toBe('Rice refill: ask for 20 or fewer at a time.');
    expect(await rows(x.sessionId)).toHaveLength(0);
    expect(await ask(f, x, [row(x.rice, { qty: 20 })])).toEqual({ wrote: true });
  });

  it('a note is stored on the line and a replay with a different note is refused', async () => {
    const f = await fixture();
    const x = await setup(f);
    const l = row(x.refill.itemId, { note: 'well done' });
    expect(await ask(f, x, [l])).toEqual({ wrote: true });
    expect(await rows(x.sessionId)).toEqual([{ name: 'Pork refill', qty: 1, note: 'well done' }]);
    expect(await ask(f, x, [{ ...l }])).toEqual({ wrote: false });
    expect(await msg(ask(f, x, [{ ...l, note: 'rare' }]))).toBe(DIFFERENT);
  });

  it('only a refill can be marked a side (editMenuItem), and the mark is audited', async () => {
    const f = await fixture();
    const x = await setup(f);
    expect(await msg(asOrg(f.orgId, (tx) => editMenuItem(f.admin, { id: f.menu.pork.itemId, refillIsSide: true }, tx)))).toBe('Only a refill item can be marked as a side.');
    await asOrg(f.orgId, (tx) => editMenuItem(f.admin, { id: x.refill.itemId, refillIsSide: true }, tx));
    const [r] = await sql<{ refill_is_side: boolean }[]>`select refill_is_side from menu_items where id = ${x.refill.itemId}`;
    expect(r!.refill_is_side).toBe(true);
    const [a] = await sql<{ n: number }[]>`select count(*)::int n from audit_log where entity_id = ${x.refill.itemId} and action = 'menu_item_edit'`;
    expect(a!.n).toBe(1);
  });

  it('the database refuses the flag on an item that is not a refill', async () => {
    const f = await fixture();
    await setup(f);
    const err = await sql`update menu_items set refill_is_side = true where id = ${f.menu.pork.itemId}`.then(() => null, (e: unknown) => e);
    expect(String((err as Error | null)?.message)).toContain('menu_items_refill_side_check');
  });
});

describe('T-670 S3 - the refill tables carry the pacing facts (advisory: nothing is blocked or recorded)', () => {
  const tableOf = async (f: Fx, x: { sessionId: string; server: Fx['counter'] }) => {
    const r = await asOrg(f.orgId, (tx) => listRefillableTables(tx, x.server, { storeId: f.storeId }));
    return r.tables.find((t) => t.sessionId === x.sessionId)!;
  };

  it('a fresh table: the package is sent and not served, no meat has facts, and the store timings are there', async () => {
    const f = await fixture();
    const x = await setup(f);
    const t = await tableOf(f, x);
    expect(t.timings).toEqual({ cooldownSeconds: 60, kitchenMinutes: 10, firstServingMinutes: 20 });
    expect(t.pacing!.packageAddedAt).not.toBeNull();
    expect(t.pacing!.packageServedAt).toBeNull();
    expect(t.pacing!.meats).toEqual({});
  });

  it('a refill asked for is "in the kitchen"; once served it is "last served" and no longer waiting; serving the package fills the first serving', async () => {
    const f = await fixture();
    const x = await setup(f);
    const l = row(x.refill.itemId);
    await ask(f, x, [l]);
    let t = await tableOf(f, x);
    expect(t.pacing!.meats[x.refill.itemId]!.inKitchenSince).not.toBeNull();
    expect(t.pacing!.meats[x.refill.itemId]!.lastServedAt).toBeNull();
    await asOrg(f.orgId, (tx) => serveLine(tx, f.kitchen, { storeId: f.storeId, pairingId: f.pairingId, lineId: l.lineId, servedAtDevice: nowIso() }));
    t = await tableOf(f, x);
    expect(t.pacing!.meats[x.refill.itemId]!.inKitchenSince).toBeNull();
    expect(t.pacing!.meats[x.refill.itemId]!.lastServedAt).not.toBeNull();
    const [pkg] = await sql<{ id: string }[]>`select id from table_session_lines where session_id = ${x.sessionId} and kind = 'package'`;
    await asOrg(f.orgId, (tx) => serveLine(tx, f.kitchen, { storeId: f.storeId, pairingId: f.pairingId, lineId: pkg!.id, servedAtDevice: nowIso() }));
    expect((await tableOf(f, x)).pacing!.packageServedAt).not.toBeNull();
  });

  it('it is advisory: a refill asked for right after a serve is still written (the server records nothing new, blocks nothing)', async () => {
    const f = await fixture();
    const x = await setup(f);
    const l = row(x.refill.itemId);
    await ask(f, x, [l]);
    await asOrg(f.orgId, (tx) => serveLine(tx, f.kitchen, { storeId: f.storeId, pairingId: f.pairingId, lineId: l.lineId, servedAtDevice: nowIso() }));
    expect(await ask(f, x, [row(x.refill.itemId)])).toEqual({ wrote: true });
    expect(await rows(x.sessionId)).toHaveLength(2);
  });
});

describe('T-671 S4 - the refill report counts what was brought, not what a payment cleared', () => {
  it('a side refill of 3: the kitchen serves 1, the payment clears the other 2 -> the table report says 1 served', async () => {
    const f = await fixture();
    const x = await setup(f);
    const l = row(x.rice, { qty: 3 });
    expect(await ask(f, x, [l])).toEqual({ wrote: true });
    await asOrg(f.orgId, (tx) => serveLine(tx, f.kitchen, { storeId: f.storeId, pairingId: f.pairingId, lineId: l.lineId, servedAtDevice: nowIso(), qty: 1 }));
    const served = async () => (await asOrg(f.orgId, (tx) => listRefillableTables(tx, x.server, { storeId: f.storeId }))).tables.find((t) => t.sessionId === x.sessionId)!.served;
    expect((await served()).total).toBe(1);
    await asOrg(f.orgId, (tx) => serveLeftoverLines(tx, f.counter, { storeId: f.storeId, pairingId: f.pairingId, sessionId: x.sessionId, at: new Date() }));
    expect((await sql<{ served_qty: number; paid_cleared_qty: number }[]>`select served_qty, paid_cleared_qty from table_session_lines where id = ${l.lineId}`)[0]).toEqual({ served_qty: 3, paid_cleared_qty: 2 });
    expect((await served()).total, 'the 2 a payment cleared were never brought').toBe(1);
  });
});

describe('T-672 S3 - a refill request queued before Side became Meat is not refused', () => {
  const flip = async (f: Fx, itemId: string, minutesAgo: number) => {
    await asOrg(f.orgId, (tx) => editMenuItem(f.admin, { id: itemId, refillIsSide: false }, tx));
    // the audit log is append-only (a trigger), so the flip is aged by moving the clock-side column the check reads
    await sql`alter table audit_log disable trigger user`;
    try {
      await sql`update audit_log set recorded_at = now() - ${minutesAgo + ' minutes'}::interval where entity_id = ${itemId} and action = 'menu_item_edit'`;
    } finally {
      // `enable trigger user` would bring the append-only guard back as ORIGIN ('O'); it is ENABLE ALWAYS ('A') — t354 checks it
      await sql`alter table audit_log enable trigger user`;
      await sql`alter table audit_log enable always trigger audit_log_append_only`;
    }
  };

  it('a side-quantity request (3) for an item flipped to a meat 2 minutes ago is accepted [kills: replay refused after the flip]', async () => {
    const f = await fixture();
    const x = await setup(f);
    await flip(f, x.rice, 2);
    expect(await ask(f, x, [row(x.rice, { qty: 3 })])).toEqual({ wrote: true });
  });

  it('...but not after the 10-minute grace, and never above the side limit [kills: grace never ends / limit skipped]', async () => {
    const f = await fixture();
    const x = await setup(f);
    await flip(f, x.rice, 11);
    expect(await msg(ask(f, x, [row(x.rice, { qty: 3 })]))).toBe('Rice refill is one refill per request. Ask again for another.');
    await flip(f, x.rice, 2);
    expect(await msg(ask(f, x, [row(x.rice, { qty: 21 })]))).toBe('Rice refill is one refill per request. Ask again for another.');
  });

  it('a meat that was never a side still takes 1 only, even if it was edited a minute ago [kills: grace applied to every recently edited meat]', async () => {
    const f = await fixture();
    const x = await setup(f);
    await sql`update menu_items set updated_at = now() where id = ${x.refill.itemId} and refill_is_side = false`;
    expect(await msg(ask(f, x, [row(x.refill.itemId, { qty: 2 })]))).toBe('Pork refill is one refill per request. Ask again for another.');
  });
});
