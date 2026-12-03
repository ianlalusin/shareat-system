import { afterAll, describe, expect, it } from 'vitest';

/**
 * T-670 S4 (Ian, 2 Dec 2026): "Only flavours the package allows" - a refill offers (the meat's flavours) INTERSECTED WITH (the table's package flavours); a package with NO flavour links = no limit (BOSS audit, v1): the meat's own flavours
 * Real PostgreSQL.
 *
 * MUTANTS (each goes red): the package side of the intersection ignored in `refillFlavour` (the intersection + inbox tests); the empty-links 'no limit' rule removed from packageAllows (the no-links test); the required-flavour check not narrowed to the
 * package's (the intersection test); the first-package choice for a legacy session replaced by the last (the legacy test); the chips not intersected (apps/erp/tests/t566-refill-flavour.test.ts).
 */
import { RefusalError } from '@shareat/db';
import { addFlavour, setAllowedFlavours, startFlavourList } from '@shareat/domain';
import { addLines, openStand, requestRefill } from '../../src/pos';
import { applyPosEvents } from '../../src/pos/inbox';
import { asOrg, closeAll, ev, fixture, makeServer0240, newStand, nowIso, RATES, signedIn, sql, uuid, type Fx } from './_fixtures/t525-pos';
import { insOptionOffer, insRule, newItem } from '../../../db/tests/integration/_fixtures/t401-menu';

afterAll(closeAll);

const ONE_PACKAGE = /^This table already has a package\./;

async function msg(p: Promise<unknown>): Promise<string> {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err, 'expected a refusal, got success').toBeInstanceOf(RefusalError);
  return (err as RefusalError).userMessage;
}

async function list(f: Fx) {
  const g = await asOrg(f.orgId, (tx) => startFlavourList(f.admin, tx));
  const ids: Record<string, string> = {};
  for (const name of ['Spicy', 'Garlic', 'Sweet']) {
    const v = await asOrg(f.orgId, (tx) => addFlavour(f.admin, { name }, tx));
    await insOptionOffer(f, v.id, '0.00');
    ids[name] = v.id;
  }
  return { groupId: g.id, ids };
}
async function sellable(f: Fx, type: 'refill' | 'package', name: string, amount: string | null) {
  const it = await newItem(f, type, name);
  await insRule(f, it.variantId);
  await sql`insert into menu_offers (org_id, store_id, variant_id, channel, daypart_id, amount, bundle_heads, extra_head_amount, withdrawn, created_by)
            values (${f.orgId}, ${f.storeId}, ${it.variantId}, 'store', ${null}, ${amount}, ${null}, ${null}, false, ${f.personId})`;
  await sql`insert into kitchen_routes (org_id, store_id, menu_item_id, station_id, created_by) values (${f.orgId}, ${f.storeId}, ${it.itemId}, ${f.grill}, ${f.personId})`;
  await new Promise((r) => setTimeout(r, 60)); // offers start at the DB clock
  return it;
}
const listRefill = (f: Fx, packageVariantId: string, refillItemId: string) =>
  sql`insert into menu_package_refills (org_id, package_variant_id, refill_item_id, created_by) values (${f.orgId}, ${packageVariantId}, ${refillItemId}, ${f.personId})`;
const allow = (f: Fx, input: Parameters<typeof setAllowedFlavours>[1]) => asOrg(f.orgId, (tx) => setAllowedFlavours(f.admin, input, tx));
async function settle(f: Fx) {
  const [last] = await sql<{ at: Date }[]>`select max(effective_from) as at from menu_option_offers where org_id = ${f.orgId}`;
  while (last?.at && Date.now() <= last.at.getTime()) await new Promise((r) => setTimeout(r, 5));
  await new Promise((r) => setTimeout(r, 60));
}
const base = (f: Fx) => ({ storeId: f.storeId, pairingId: f.pairingId });
const pkgLine = (pkg: { itemId: string; variantId: string }, lineId = uuid()) => ({ lineId, menuItemId: pkg.itemId, variantId: pkg.variantId, qty: 2, addedAtDevice: nowIso() });
async function seat(f: Fx, pkg: { itemId: string; variantId: string } = f.menu.unli, lineId = uuid()): Promise<string> {
  const stand = await newStand(f);
  const sessionId = uuid();
  await asOrg(f.orgId, (tx) =>
    openStand(tx, f.counter, { ...base(f), sessionId, mode: 'dine_in', standId: stand.id, headsCashier: 2, openedAtDevice: nowIso(), lines: [pkgLine(pkg, lineId)] }),
  );
  return sessionId;
}
const ask = (f: Fx, server: Fx['counter'], sessionId: string, itemId: string, optionValueIds?: string[]) =>
  asOrg(f.orgId, (tx) => requestRefill(tx, server, { storeId: f.storeId, pairingId: null, sessionId, lines: [{ lineId: uuid(), menuItemId: itemId, qty: 1, addedAtDevice: nowIso(), ...(optionValueIds ? { optionValueIds } : {}) }] }));
const add = (f: Fx, sessionId: string, itemId: string, variantId: string, qty = 1) =>
  asOrg(f.orgId, (tx) => addLines(tx, f.counter, { ...base(f), sessionId, lines: [{ lineId: uuid(), menuItemId: itemId, variantId, qty, addedAtDevice: nowIso() }] }));
const refills = (sessionId: string) => sql<{ name: string }[]>`select name from table_session_lines where session_id = ${sessionId} and kind = 'refill' order by name`;
const packageLines = async (sessionId: string) => (await sql<{ n: number }[]>`select count(*)::int n from table_session_lines where session_id = ${sessionId} and kind = 'package' and cancelled_qty < qty`)[0]!.n;

/** The flavour list (Spicy, Garlic, Sweet) and a Pork refill the standard package lists, allowing Spicy + Garlic (exactly one, required). The package itself is linked by the test. */
async function menuWith(f: Fx) {
  const l = await list(f);
  const pork = await sellable(f, 'refill', 'Pork refill', null);
  await listRefill(f, f.menu.unli.variantId, pork.itemId);
  await allow(f, { menuItemId: pork.itemId, optionValueIds: [l.ids.Spicy!, l.ids.Garlic!], min: 1, max: 1 });
  return { l, pork };
}

describe('T-670 S4 - a refill offers only the flavours the package allows', () => {
  it('the offer is the intersection: the package allows Spicy + Sweet, the meat Spicy + Garlic, so only Spicy', async () => {
    const f = await fixture();
    const { l, pork } = await menuWith(f);
    await allow(f, { variantId: f.menu.unli.variantId, optionValueIds: [l.ids.Spicy!, l.ids.Sweet!], min: 0, max: 2 });
    await settle(f);
    const sessionId = await seat(f);
    const server = await makeServer0240(f);
    expect(await msg(ask(f, server, sessionId, pork.itemId, [l.ids.Garlic!]))).toBe("Garlic is not one of the flavours this table's package allows.");
    expect(await msg(ask(f, server, sessionId, pork.itemId, [l.ids.Sweet!]))).toBe('That flavour is not available for Pork refill.'); // the package allows it, the meat does not
    expect(await msg(ask(f, server, sessionId, pork.itemId))).toBe('Choose a flavour for Pork refill.'); // Spicy is on offer, so one is required
    expect(await refills(sessionId)).toHaveLength(0);
    await ask(f, server, sessionId, pork.itemId, [l.ids.Spicy!]);
    expect(await refills(sessionId)).toEqual([{ name: 'Pork refill - Spicy' }]);
  });

  it('a required flavour is NOT demanded when the package shares none of the meat\'s flavours (no broken picker)', async () => {
    const f = await fixture();
    const { l, pork } = await menuWith(f);
    await allow(f, { variantId: f.menu.unli.variantId, optionValueIds: [l.ids.Sweet!], min: 0, max: 1 }); // Sweet is not one of the meat's
    await settle(f);
    const sessionId = await seat(f);
    const server = await makeServer0240(f);
    expect(await ask(f, server, sessionId, pork.itemId)).toEqual({ wrote: true });
    expect(await refills(sessionId)).toEqual([{ name: 'Pork refill' }]);
  });

  it("a package with NO flavour links = no limit (BOSS, v1): the refill keeps the meat's own flavours, and the flavour is still required", async () => {
    const f = await fixture();
    const { l, pork } = await menuWith(f);
    await settle(f);
    const sessionId = await seat(f);
    const server = await makeServer0240(f);
    expect(await msg(ask(f, server, sessionId, pork.itemId))).toBe('Choose a flavour for Pork refill.'); // required-check unchanged
    expect(await msg(ask(f, server, sessionId, pork.itemId, [l.ids.Sweet!]))).toBe('That flavour is not available for Pork refill.'); // the meat's own list still rules
    await ask(f, server, sessionId, pork.itemId, [l.ids.Garlic!]);
    expect(await refills(sessionId)).toEqual([{ name: 'Pork refill - Garlic' }]);
  });

  it('a replayed refill.requested with a flavour OUTSIDE the intersection is quarantined (not a crash), nothing written', async () => {
    const f = await fixture();
    const { l, pork } = await menuWith(f);
    await allow(f, { variantId: f.menu.unli.variantId, optionValueIds: [l.ids.Spicy!], min: 0, max: 1 });
    await settle(f);
    const sessionId = await seat(f);
    const server = await makeServer0240(f);
    await signedIn(f, f.counterId, server.personId);
    const r = await applyPosEvents(
      {
        pairing: { pairingId: f.pairingId, orgId: f.orgId, storeId: f.storeId },
        events: [
          ev(1, 'refill.requested', server.personId, { sessionId, lines: [{ lineId: uuid(), menuItemId: pork.itemId, qty: 1, addedAtDevice: nowIso(), optionValueIds: [l.ids.Garlic!] }] }),
          ev(2, 'refill.requested', server.personId, { sessionId, lines: [{ lineId: uuid(), menuItemId: pork.itemId, qty: 1, addedAtDevice: nowIso(), optionValueIds: [l.ids.Spicy!] }] }),
        ],
      },
      RATES,
    );
    expect(r.results.map((x) => x.status)).toEqual(['quarantined', 'applied']);
    expect(r.results[0]!.error).toBe("POS_EVENT_REFUSED: Garlic is not one of the flavours this table's package allows.");
    expect(await refills(sessionId)).toEqual([{ name: 'Pork refill - Spicy' }]);
  });

  it('a legacy table holding TWO packages: refills use the FIRST package that lists the meat', async () => {
    const f = await fixture();
    const { l, pork } = await menuWith(f);
    const premium = await sellable(f, 'package', 'Premium Unli', '599.00');
    await listRefill(f, premium.variantId, pork.itemId);
    await allow(f, { variantId: f.menu.unli.variantId, optionValueIds: [l.ids.Spicy!], min: 0, max: 1 });
    await allow(f, { variantId: premium.variantId, optionValueIds: [l.ids.Garlic!], min: 0, max: 1 });
    await settle(f);
    const sessionId = await seat(f);
    // addLines now refuses a second package, so the legacy session (from before one-package-per-table) is built straight in the table.
    await sql`insert into table_session_lines (id, org_id, store_id, session_id, kind, menu_item_id, menu_item_variant_id, name, qty, unit_price, kitchen_station_id, added_by, added_on_pairing_id, added_at_device)
              select gen_random_uuid(), org_id, store_id, session_id, kind, ${premium.itemId}, ${premium.variantId}, 'Premium Unli', qty, '599.00', kitchen_station_id, added_by, added_on_pairing_id, added_at_device + interval '2 seconds'
              from table_session_lines where session_id = ${sessionId} and kind = 'package'`;
    const server = await makeServer0240(f);
    expect(await msg(ask(f, server, sessionId, pork.itemId, [l.ids.Garlic!]))).toBe("Garlic is not one of the flavours this table's package allows.");
    await ask(f, server, sessionId, pork.itemId, [l.ids.Spicy!]);
    expect(await refills(sessionId)).toEqual([{ name: 'Pork refill - Spicy' }]);
    expect(await packageLines(sessionId)).toBe(2); // untouched
  });
});
