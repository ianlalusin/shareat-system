import { afterAll, describe, expect, it } from 'vitest';

/**
 * T-671 S5 (v1's AddonsPOSModal; Ian, 2 Dec 2026 "copy v1"): a server's PHONE adds add-ons to an open table through the SAME `addLines` (no new path). The Server position holds
 * `request_pos_refill` and not `record_sale`; that right adds à-la-carte lines and never a package. Real PostgreSQL, the REAL Server rows from migration 0240.
 * ✅ Server adds an add-on · ✗ a person with neither right is refused · ✗ a manager of another store is refused · ✗ the Server adds no package (nothing written) · the till is unchanged.
 *
 * MUTANTS (each goes red): `addOnsOnly` forced true (the till can no longer sell a package: the till test); `addOnsOnly` forced false / the package check removed (the Server's package test);
 * authorize() left on `record_sale` only (the Server's add-on test); `request_pos_refill` check dropped so anyone is let through (the two refusal tests).
 */
import { AuthorizationError } from '@shareat/auth';
import { RefusalError } from '@shareat/db';
import { addLines, openStand } from '../../src/pos';
import { applyPosEvents } from '../../src/pos/inbox';
import { readPosState } from '../../src/pos/snapshot';
import { insRule, newItem } from '../../../db/tests/integration/_fixtures/t401-menu';
import { grantEverydayPositionAccess } from './_fixtures/staff-everyday-access';
import { asOrg, closeAll, ev, fixture, linesAddedPayload, makeServer0240, makeStaff, newStand, nowIso, signedIn, sql, uuid, type Fx } from './_fixtures/t525-pos';

afterAll(closeAll);

const NO_PACKAGE = /^A package is sold at the till\./;
async function msg(p: Promise<unknown>): Promise<string> {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err, 'expected a refusal, got success').toBeInstanceOf(RefusalError);
  return (err as RefusalError).userMessage;
}
/** An authorize() refusal (the right is missing). */
async function denied(p: Promise<unknown>): Promise<void> {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err, 'expected the right to be refused').toBeInstanceOf(AuthorizationError);
}
const phone = (f: Fx) => ({ storeId: f.storeId, pairingId: null as string | null });
const lineOf = (itemId: string, variantId: string, qty = 1) => ({ lineId: uuid(), menuItemId: itemId, variantId, qty, addedAtDevice: nowIso() });
/** An open dine-in table holding one package line (heads 2), seated at the till. */
async function seatedWithPackage(f: Fx): Promise<string> {
  await new Promise((r) => setTimeout(r, 120)); // the fixture's offers start at the DB clock
  const stand = await newStand(f);
  const sessionId = uuid();
  await asOrg(f.orgId, (tx) =>
    openStand(tx, f.counter, { storeId: f.storeId, pairingId: f.pairingId, sessionId, mode: 'dine_in', standId: stand.id, headsCashier: 2, openedAtDevice: nowIso(), lines: [lineOf(f.menu.unli.itemId, f.menu.unli.variantId, 2)] }),
  );
  return sessionId;
}
/** An open dine-in table with NO package (a la carte only). */
async function seatedALaCarte(f: Fx): Promise<string> {
  await new Promise((r) => setTimeout(r, 120));
  const stand = await newStand(f);
  const sessionId = uuid();
  await asOrg(f.orgId, (tx) =>
    openStand(tx, f.counter, { storeId: f.storeId, pairingId: f.pairingId, sessionId, mode: 'dine_in', standId: stand.id, headsCashier: 2, openedAtDevice: nowIso(), lines: [lineOf(f.menu.pork.itemId, f.menu.pork.variantId, 1)] }),
  );
  return sessionId;
}
const linesOf = async (sessionId: string) => (await sql<{ n: number }[]>`select count(*)::int n from table_session_lines where session_id = ${sessionId}`)[0]!.n;

describe('T-671 S5 - the server phone adds add-ons', () => {
  it('✅ a Server (request_pos_refill, no record_sale) adds an add-on to an open table from a phone (no pairing); a replay is acknowledged', async () => {
    const f = await fixture();
    const server = await makeServer0240(f);
    const sessionId = await seatedWithPackage(f);
    const before = await linesOf(sessionId);
    const line = lineOf(f.menu.cola.itemId, f.menu.cola.variantId, 3);
    expect(await asOrg(f.orgId, (tx) => addLines(tx, server, { ...phone(f), sessionId, lines: [line] }))).toEqual({ wrote: true });
    expect(await linesOf(sessionId)).toBe(before + 1);
    const [row] = await sql<{ added_by: string; kind: string; qty: number }[]>`select added_by, kind, qty from table_session_lines where id = ${line.lineId}`;
    expect(row).toMatchObject({ added_by: server.personId, kind: 'item', qty: 3 });
    expect(await asOrg(f.orgId, (tx) => addLines(tx, server, { ...phone(f), sessionId, lines: [line] }))).toEqual({ wrote: false });
    expect(await linesOf(sessionId)).toBe(before + 1);
  });

  it('✗ a person with NEITHER record_sale nor request_pos_refill is refused; nothing is written', async () => {
    const f = await fixture();
    const sessionId = await seatedWithPackage(f);
    const before = await linesOf(sessionId);
    const nobody = { orgId: f.orgId, personId: await makeStaff({ ...f, storeId: f.storeId }, 'No Rights', ['serve_pos_ticket']) };
    await denied(asOrg(f.orgId, (tx) => addLines(tx, nobody, { ...phone(f), sessionId, lines: [lineOf(f.menu.cola.itemId, f.menu.cola.variantId)] })));
    expect(await linesOf(sessionId)).toBe(before);
  });

  it('✗ a manager of ANOTHER store is refused at this store', async () => {
    const f = await fixture();
    const sessionId = await seatedWithPackage(f);
    const before = await linesOf(sessionId);
    await denied(asOrg(f.orgId, (tx) => addLines(tx, f.managerOther, { ...phone(f), sessionId, lines: [lineOf(f.menu.cola.itemId, f.menu.cola.variantId)] })));
    expect(await linesOf(sessionId)).toBe(before);
  });

  it('✗ a Server adds NO package - not to an a-la-carte table, not as a second one: refused in words, nothing written', async () => {
    const f = await fixture();
    const server = await makeServer0240(f);
    const carte = await seatedALaCarte(f);
    const before = await linesOf(carte);
    expect(await msg(asOrg(f.orgId, (tx) => addLines(tx, server, { ...phone(f), sessionId: carte, lines: [lineOf(f.menu.unli.itemId, f.menu.unli.variantId, 2)] })))).toMatch(NO_PACKAGE);
    expect(await linesOf(carte)).toBe(before);
    // a package mixed in with an add-on refuses the whole request: the add-on is not written either
    expect(await msg(asOrg(f.orgId, (tx) => addLines(tx, server, { ...phone(f), sessionId: carte, lines: [lineOf(f.menu.cola.itemId, f.menu.cola.variantId), lineOf(f.menu.unli.itemId, f.menu.unli.variantId, 2)] })))).toMatch(NO_PACKAGE);
    expect(await linesOf(carte)).toBe(before);
  });

  it('the till is unchanged: a cashier (record_sale) still adds a package to an a-la-carte table, and add-ons to a package table', async () => {
    const f = await fixture();
    const carte = await seatedALaCarte(f);
    const pairing = { storeId: f.storeId, pairingId: f.pairingId };
    expect(await asOrg(f.orgId, (tx) => addLines(tx, f.counter, { ...pairing, sessionId: carte, lines: [lineOf(f.menu.unli.itemId, f.menu.unli.variantId, 2)] }))).toEqual({ wrote: true });
    expect(await asOrg(f.orgId, (tx) => addLines(tx, f.counter, { ...pairing, sessionId: carte, lines: [lineOf(f.menu.cola.itemId, f.menu.cola.variantId)] }))).toEqual({ wrote: true });
  });
});

describe('T-671 S5 audit - v1 parity', () => {
  it('✅ a Server adds an add-on to an A-LA-CARTE-ONLY table too (v1 shows Add-on on every open table) [kills: a package-only gate]', async () => {
    const f = await fixture();
    const server = await makeServer0240(f);
    const carte = await seatedALaCarte(f);
    const before = await linesOf(carte);
    expect(await asOrg(f.orgId, (tx) => addLines(tx, server, { ...phone(f), sessionId: carte, lines: [lineOf(f.menu.cola.itemId, f.menu.cola.variantId)] }))).toEqual({ wrote: true });
    expect(await linesOf(carte)).toBe(before + 1);
  });

  it('✅ the state poll hands a Server the open tables (all of them, package or not); a person with neither right gets null [kills: openStands left to record_sale only]', async () => {
    const f = await fixture();
    const server = await makeServer0240(f);
    const carte = await seatedALaCarte(f);
    const pkg = await seatedWithPackage(f);
    const read = async (who: { orgId: string; personId: string }) => {
      const r = await readPosState(who, { storeId: f.storeId, since: -1 });
      if (r.status !== 'ok') throw new Error('state: ' + r.status);
      return r.body.openStands as { sessionId: string }[] | null;
    };
    const ids = (await read(server))!.map((s) => s.sessionId);
    expect(ids).toEqual(expect.arrayContaining([carte, pkg]));
    const nobody = { orgId: f.orgId, personId: await makeStaff({ ...f, storeId: f.storeId }, 'Kitchen Only', ['serve_pos_ticket']) };
    expect(await read(nobody)).toBeNull();
  });

  it('✗ a ZERO-priced add-on is refused from the phone in words, nothing written; the till still sells it [kills: the price check removed]', async () => {
    const f = await fixture();
    const server = await makeServer0240(f);
    const free = await newItem(f, 'a_la_carte', 'Free sauce');
    await insRule(f, free.variantId);
    await sql`insert into menu_offers (org_id, store_id, variant_id, channel, daypart_id, amount, bundle_heads, extra_head_amount, withdrawn, created_by) values (${f.orgId}, ${f.storeId}, ${free.variantId}, 'store', ${null}, '0.00', ${null}, ${null}, false, ${f.personId})`;
    await sql`insert into kitchen_routes (org_id, store_id, menu_item_id, station_id, created_by) values (${f.orgId}, ${f.storeId}, ${free.itemId}, ${f.grill}, ${f.personId})`;
    const sessionId = await seatedWithPackage(f);
    const before = await linesOf(sessionId);
    expect(await msg(asOrg(f.orgId, (tx) => addLines(tx, server, { ...phone(f), sessionId, lines: [lineOf(free.itemId, free.variantId)] })))).toMatch(/no price/);
    expect(await linesOf(sessionId)).toBe(before);
    expect(await asOrg(f.orgId, (tx) => addLines(tx, f.counter, { storeId: f.storeId, pairingId: f.pairingId, sessionId, lines: [lineOf(free.itemId, free.variantId)] }))).toEqual({ wrote: true });
  });

  it('OFFLINE path: the tablet outbox replays lines.added from a server-only person: APPLIED for an add-on, QUARANTINED (in words) for a package [kills: the inbox running a package for a phone-right person]', async () => {
    const f = await fixture();
    const server = await makeServer0240(f);
    await signedIn(f, server.personId);
    const sessionId = await seatedWithPackage(f);
    const pairing = { pairingId: f.pairingId, orgId: f.orgId, storeId: f.storeId };
    const addon = uuid();
    const out = await applyPosEvents({ pairing, events: [ev(1, 'lines.added', server.personId, linesAddedPayload(sessionId, [{ lineId: addon, item: f.menu.cola, qty: 2 }]))] });
    expect(out.results.map((r) => r.status), JSON.stringify(out.results)).toEqual(['applied']);
    expect((await sql`select qty from table_session_lines where id = ${addon}`)[0]).toMatchObject({ qty: 2 });
    const carte = await seatedALaCarte(f);
    const pk = uuid();
    const bad = await applyPosEvents({ pairing, events: [ev(2, 'lines.added', server.personId, linesAddedPayload(carte, [{ lineId: pk, item: f.menu.unli, qty: 2 }]))] });
    expect(bad.results.map((r) => r.status)).toEqual(['quarantined']);
    expect(bad.results[0]!.error).toContain('A package is sold at the till.');
    expect(await sql`select 1 from table_session_lines where id = ${pk}`).toHaveLength(0);
  });

  it('mixed rights: record_sale at store A and request_pos_refill at store B: add-ons only at B, a package still fine at A [kills: addOnsOnly judged org-wide]', async () => {
    const f = await fixture();
    const base = { orgId: f.orgId, storeId: f.storeId, adminId: f.adminId };
    const personId = await makeStaff(base, 'Mixed Person'); // everyday (record_sale) at A
    const [n] = await sql<{ n: number }[]>`select count(*)::int n from employments where org_id = ${f.orgId} and store_id = ${f.store2Id}`;
    await sql`insert into person_store_scope (person_id, store_id) values (${personId}, ${f.store2Id})`;
    const code = `SE-${String(n!.n + 1).padStart(3, '0')}`;
    const [emp] = await sql<{ id: string }[]>`insert into employments (org_id, store_id, person_id, staff_code, employment_status, started_on) values (${f.orgId}, ${f.store2Id}, ${personId}, ${code}, 'regular', '2025-01-01') returning id`;
    await grantEverydayPositionAccess(sql, { orgId: f.orgId, storeId: f.store2Id, employmentId: emp!.id, personId, setBy: f.adminId, capabilities: ['request_pos_refill'] } as never);
    const mixed = { orgId: f.orgId, personId };
    // store B: the same menu on sale, a pos row, one open table
    await sql`insert into pos_stores (org_id, store_id, mode, live_from, changed_by) values (${f.orgId}, ${f.store2Id}, 'test', ${null}, ${f.personId})`;
    for (const [it, amt] of [[f.menu.unli, '449.00'], [f.menu.cola, '80.00']] as const) {
      await sql`insert into menu_offers (org_id, store_id, variant_id, channel, daypart_id, amount, bundle_heads, extra_head_amount, withdrawn, created_by) values (${f.orgId}, ${f.store2Id}, ${it.variantId}, 'store', ${null}, ${amt}, ${null}, ${null}, false, ${f.personId})`;
    }
    const [grillB] = await sql<{ id: string }[]>`insert into kitchen_stations (org_id, store_id, name, created_by) values (${f.orgId}, ${f.store2Id}, 'Grill B', ${f.personId}) returning id`;
    for (const it of [f.menu.unli, f.menu.cola]) await sql`insert into kitchen_routes (org_id, store_id, menu_item_id, station_id, created_by) values (${f.orgId}, ${f.store2Id}, ${it.itemId}, ${grillB!.id}, ${f.personId})`;
    await new Promise((r) => setTimeout(r, 120));
    const sessionB = uuid();
    await asOrg(f.orgId, (tx) => openStand(tx, f.admin, { storeId: f.store2Id, pairingId: f.pairingBId, sessionId: sessionB, mode: 'dine_in', standId: f.standB, headsCashier: 2, openedAtDevice: nowIso(), lines: [] }));
    const atB = { storeId: f.store2Id, pairingId: null as string | null };
    expect(await asOrg(f.orgId, (tx) => addLines(tx, mixed, { ...atB, sessionId: sessionB, lines: [lineOf(f.menu.cola.itemId, f.menu.cola.variantId)] }))).toEqual({ wrote: true });
    expect(await msg(asOrg(f.orgId, (tx) => addLines(tx, mixed, { ...atB, sessionId: sessionB, lines: [lineOf(f.menu.unli.itemId, f.menu.unli.variantId, 2)] })))).toMatch(NO_PACKAGE);
    const carte = await seatedALaCarte(f);
    expect(await asOrg(f.orgId, (tx) => addLines(tx, mixed, { storeId: f.storeId, pairingId: f.pairingId, sessionId: carte, lines: [lineOf(f.menu.unli.itemId, f.menu.unli.variantId, 2)] }))).toEqual({ wrote: true });
  });
});
