import { afterAll, describe, expect, it } from 'vitest';

/**
 * T-670 S5 (Ian, 2 Dec 2026: "only 1 package is allowed per table also" / "1 table cant order more than 1 package"): addLines / openStand never write a second package or another
 * package variant. One function, `writeLines`, serves the cashier, the server phone, the lobby seat and a replayed outbox. Real PostgreSQL.
 *
 * MUTANTS (each goes red): the one-package check removed from `writeLines` (the add-items and same-request tests); only the same request judged, the table's live packages not read (the
 * add-items test); a replayed original package line judged as new (the replay test); the check made per VARIANT instead of per package item (the variant test); the inbox path bypassing the check (the inbox replay test).
 */
import { RefusalError } from '@shareat/db';
import { addLines, openStand } from '../../src/pos';
import { applyPosEvents } from '../../src/pos/inbox';
import { asOrg, closeAll, ev, fixture, linesAddedPayload, newStand, nowIso, RATES, signedIn, sql, standOpenedPayload, uuid, type Fx } from './_fixtures/t525-pos';
import { insRule, newItem } from '../../../db/tests/integration/_fixtures/t401-menu';

afterAll(closeAll);

const ONE_PACKAGE = /^This table already has a package\./;

async function msg(p: Promise<unknown>): Promise<string> {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err, 'expected a refusal, got success').toBeInstanceOf(RefusalError);
  return (err as RefusalError).userMessage;
}
/** A second package on the menu, on sale at the store. */
async function premiumPackage(f: Fx) {
  const it = await newItem(f, 'package', 'Premium Unli');
  await insRule(f, it.variantId);
  await sql`insert into menu_offers (org_id, store_id, variant_id, channel, daypart_id, amount, bundle_heads, extra_head_amount, withdrawn, created_by)
            values (${f.orgId}, ${f.storeId}, ${it.variantId}, 'store', ${null}, '599.00', ${null}, ${null}, false, ${f.personId})`;
  await sql`insert into kitchen_routes (org_id, store_id, menu_item_id, station_id, created_by) values (${f.orgId}, ${f.storeId}, ${it.itemId}, ${f.grill}, ${f.personId})`;
  await new Promise((r) => setTimeout(r, 60)); // offers start at the DB clock
  return it;
}
const base = (f: Fx) => ({ storeId: f.storeId, pairingId: f.pairingId });
const pkgLine = (pkg: { itemId: string; variantId: string }, lineId = uuid()) => ({ lineId, menuItemId: pkg.itemId, variantId: pkg.variantId, qty: 2, addedAtDevice: nowIso() });
async function seat(f: Fx, lineId = uuid()): Promise<string> {
  await new Promise((r) => setTimeout(r, 120)); // the fixture's offers start at the DB clock: a seating stamped by this process must come after them
  const stand = await newStand(f);
  const sessionId = uuid();
  await asOrg(f.orgId, (tx) =>
    openStand(tx, f.counter, { ...base(f), sessionId, mode: 'dine_in', standId: stand.id, headsCashier: 2, openedAtDevice: nowIso(), lines: [pkgLine(f.menu.unli, lineId)] }),
  );
  return sessionId;
}
const add = (f: Fx, sessionId: string, itemId: string, variantId: string, qty = 1) =>
  asOrg(f.orgId, (tx) => addLines(tx, f.counter, { ...base(f), sessionId, lines: [{ lineId: uuid(), menuItemId: itemId, variantId, qty, addedAtDevice: nowIso() }] }));
const packageLines = async (sessionId: string) => (await sql<{ n: number }[]>`select count(*)::int n from table_session_lines where session_id = ${sessionId} and kind = 'package' and cancelled_qty < qty`)[0]!.n;

describe('T-670 S5 - one package per table', () => {
  it('"Add items" never adds a second package or another variant: refused in words, nothing written; a la carte still goes through', async () => {
    const f = await fixture();
    const premium = await premiumPackage(f);
    const sessionId = await seat(f);
    expect(await msg(add(f, sessionId, premium.itemId, premium.variantId))).toMatch(ONE_PACKAGE); // another package
    expect(await msg(add(f, sessionId, f.menu.unli.itemId, f.menu.unli.variantId))).toMatch(ONE_PACKAGE); // the same package again, a new line
    expect(await packageLines(sessionId)).toBe(1);
    expect(await add(f, sessionId, f.menu.pork.itemId, f.menu.pork.variantId, 2)).toEqual({ wrote: true });
  });

  it('seating with two packages in one request is refused and the table is not opened; one package seats as today', async () => {
    const f = await fixture();
    const premium = await premiumPackage(f);
    const stand = await newStand(f);
    const bad = uuid();
    expect(
      await msg(asOrg(f.orgId, (tx) => openStand(tx, f.counter, { ...base(f), sessionId: bad, mode: 'dine_in', standId: stand.id, headsCashier: 2, openedAtDevice: nowIso(), lines: [pkgLine(f.menu.unli), pkgLine(premium)] }))),
    ).toMatch(ONE_PACKAGE);
    expect((await sql<{ n: number }[]>`select count(*)::int n from table_sessions where id = ${bad}`)[0]!.n).toBe(0);
    expect(await packageLines(await seat(f))).toBe(1);
  });

  it('a replay of the original package line is still acknowledged (the check judges only NEW lines)', async () => {
    const f = await fixture();
    const lineId = uuid();
    const sessionId = await seat(f, lineId);
    const replay = await asOrg(f.orgId, (tx) => addLines(tx, f.counter, { ...base(f), sessionId, lines: [pkgLine(f.menu.unli, lineId)] }));
    expect(replay).toEqual({ wrote: false });
    expect(await packageLines(sessionId)).toBe(1);
  });

  it('a package line that was cancelled does not count: the table may take another', async () => {
    const f = await fixture();
    const lineId = uuid();
    const sessionId = await seat(f, lineId);
    await sql`update table_session_lines set cancelled_qty = qty, kitchen_status = 'cancelled' where id = ${lineId}`; // as a swap leaves the old line
    const premium = await premiumPackage(f);
    expect(await add(f, sessionId, premium.itemId, premium.variantId, 2)).toEqual({ wrote: true });
    expect(await packageLines(sessionId)).toBe(1);
  });
});

describe('T-670 S5 audit - another variant of the same package, and a replayed outbox', () => {
  it('another VARIANT (size) of the package the table already has is refused too', async () => {
    const f = await fixture();
    const sessionId = await seat(f);
    const [v2] = await sql<{ id: string }[]>`insert into menu_item_variants (org_id, menu_item_id, label, is_default, sort_order, status, created_by)
      values (${f.orgId}, ${f.menu.unli.itemId}, 'Large', false, 1, 'active', ${f.personId}) returning id`;
    await insRule(f, v2!.id);
    await sql`insert into menu_offers (org_id, store_id, variant_id, channel, daypart_id, amount, bundle_heads, extra_head_amount, withdrawn, created_by)
              values (${f.orgId}, ${f.storeId}, ${v2!.id}, 'store', ${null}, '399.00', ${null}, ${null}, false, ${f.personId})`;
    await new Promise((r) => setTimeout(r, 60));
    expect(await msg(add(f, sessionId, f.menu.unli.itemId, v2!.id))).toMatch(ONE_PACKAGE);
    expect(await packageLines(sessionId)).toBe(1);
  });

  it('a replayed lines.added carrying a SECOND package is quarantined (not a crash), nothing written, and the events after it still run', async () => {
    const f = await fixture();
    const premium = await premiumPackage(f);
    await signedIn(f, f.counterId);
    const sessionId = uuid();
    const r = await applyPosEvents(
      {
        pairing: { pairingId: f.pairingId, orgId: f.orgId, storeId: f.storeId },
        events: [
          ev(1, 'stand.opened', f.counterId, standOpenedPayload(sessionId, (await newStand(f)).id)),
          ev(2, 'lines.added', f.counterId, linesAddedPayload(sessionId, [{ lineId: uuid(), item: f.menu.unli, qty: 2 }])),
          ev(3, 'lines.added', f.counterId, linesAddedPayload(sessionId, [{ lineId: uuid(), item: premium, qty: 2 }])),
          ev(4, 'lines.added', f.counterId, linesAddedPayload(sessionId, [{ lineId: uuid(), item: f.menu.pork, qty: 1 }])),
        ],
      },
      RATES,
    );
    expect(r.results.map((x) => x.status)).toEqual(['applied', 'applied', 'quarantined', 'applied']);
    expect(r.results[2]!.error).toMatch(/^POS_EVENT_REFUSED: This table already has a package\./);
    expect(await packageLines(sessionId)).toBe(1);
  });
});
