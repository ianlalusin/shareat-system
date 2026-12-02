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
import { asOrg, closeAll, fixture, makeServer0240, makeStaff, newStand, nowIso, sql, uuid, type Fx } from './_fixtures/t525-pos';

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
