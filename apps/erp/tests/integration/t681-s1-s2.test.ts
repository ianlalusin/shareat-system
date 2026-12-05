import { afterAll, describe, expect, it } from 'vitest';
import { RefusalError } from '@shareat/db';
import { addLines, confirmHeads, loadStoreMenu, openStand, unlockHeads } from '../../../../packages/domain/src';
import { refillMeats } from '../../src/app/pos/_refills/meats';
import { asOrg, closeAll, fixture, makeServer0240, newStand, nowIso, sql, uuid, type Fx } from '../../../../packages/domain/tests/integration/_fixtures/t525-pos';
import { insOptionOffer, insRule, newItem, newOption } from '../../../../packages/db/tests/integration/_fixtures/t401-menu';

/**
 * T-681 S1 + S2 on real PostgreSQL.
 *   S1 THE FLAVOUR ROOT CAUSE (found on a seeded store): a flavour linked to a refill and its package but with NO store offer row is shown by the ERP catalogue and dropped by the POS projection
 *   (`project.ts` channelDelta: a value is orderable only with a per-store option offer). Adding or ticking a flavour writes no offer. The refill screen must show exactly the flavours the package allows AND the store sells.
 *   S2 THE COUNT LOCK: the server's first count is direct (higher count bills, raise-only), a second DIFFERENT count is refused ("Ask the cashier to change it"), the same number is a no-op replay.
 */
afterAll(closeAll);

const sentence = async (p: Promise<unknown>): Promise<string> => {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err, 'expected a refusal, got success').not.toBeNull();
  expect(err).toBeInstanceOf(RefusalError);
  return (err as RefusalError).userMessage;
};

/** A package table, a refill meat linked to a flavour group (the package is linked to it too). `offer`: write the store option offer row. */
async function seat(f: Fx, o: { offer: boolean; onlyOnOtherVariant?: boolean }) {
  const meat = await newItem(f, 'refill', 'Pork refill');
  await insRule(f, meat.variantId);
  await sql`insert into menu_offers (org_id, store_id, variant_id, channel, daypart_id, amount, bundle_heads, extra_head_amount, withdrawn, created_by)
            values (${f.orgId}, ${f.storeId}, ${meat.variantId}, 'store', ${null}, ${null}, ${null}, ${null}, false, ${f.personId})`;
  await sql`insert into kitchen_routes (org_id, store_id, menu_item_id, station_id, created_by) values (${f.orgId}, ${f.storeId}, ${meat.itemId}, ${f.grill}, ${f.personId})`;
  await sql`insert into menu_package_refills (org_id, package_variant_id, refill_item_id, created_by) values (${f.orgId}, ${f.menu.unli.variantId}, ${meat.itemId}, ${f.personId})`;
  const opt = await newOption(f);
  await sql`update menu_option_values set name = 'Bulgogi' where id = ${opt.valueId}`;
  if (o.offer) await insOptionOffer(f, opt.valueId, '0.00');
  if (o.onlyOnOtherVariant) {
    // the flavour is linked on a SECOND, non-default size only: the default size (what a refill is asked at) has no link of its own and the item has none either
    const [v2] = await sql<{ id: string }[]>`insert into menu_item_variants (org_id, menu_item_id, label, is_default, sort_order, status, created_by) values (${f.orgId}, ${meat.itemId}, 'Big', false, 1, 'active', ${f.personId}) returning id`;
    await insRule(f, v2!.id);
    await sql`insert into menu_offers (org_id, store_id, variant_id, channel, daypart_id, amount, bundle_heads, extra_head_amount, withdrawn, created_by) values (${f.orgId}, ${f.storeId}, ${v2!.id}, 'store', ${null}, ${null}, ${null}, ${null}, false, ${f.personId})`;
    await sql`insert into menu_option_group_links (org_id, option_group_id, variant_id, status, created_by) values (${f.orgId}, ${opt.groupId}, ${v2!.id}, 'active', ${f.personId})`;
  } else {
    await sql`insert into menu_option_group_links (org_id, option_group_id, menu_item_id, status, created_by) values (${f.orgId}, ${opt.groupId}, ${meat.itemId}, 'active', ${f.personId})`;
  }
  await sql`insert into menu_option_group_links (org_id, option_group_id, menu_item_id, status, created_by) values (${f.orgId}, ${opt.groupId}, ${f.menu.unli.itemId}, 'active', ${f.personId})`;
  await new Promise((r) => setTimeout(r, 60)); // offers start at the DB clock
  const menu = await asOrg(f.orgId, (tx) => loadStoreMenu(tx, f.orgId, f.storeId));
  return refillMeats(menu as never, f.menu.unli.variantId).find((m) => m.itemId === meat.itemId)!;
}

describe('S1 - what the refill screen shows on a seeded store', () => {
  it('flavour linked to the refill AND its package, with a store offer: the pill is there', async () => {
    const m = await seat(await fixture(), { offer: true });
    expect(m.flavours.map((x) => x.name)).toEqual(['Bulgogi']);
    expect(m.flavoursNotOnSale).toBe(false);
  });

  it('THE CAUSE: the same links with NO store offer row: no pill, and the meat says "linked but on sale nowhere" [mutant: flag always false -> silent screen]', async () => {
    const m = await seat(await fixture(), { offer: false });
    expect(m.flavours).toEqual([]);
    expect(m.flavoursNotOnSale).toBe(true);
  });

  it('a flavour linked only on a NON-default size is not the default size\'s flavour (pinned: a refill is asked at the default size)', async () => {
    const m = await seat(await fixture(), { offer: true, onlyOnOtherVariant: true });
    expect(m.flavours).toEqual([]);
    expect(m.flavoursNotOnSale).toBe(false); // no link at the size that is asked: plain refill, nothing to warn about
  });
});

describe('S2 - the count lock', () => {
  async function table(f: Fx, cashier = 2) {
    const st = await newStand(f);
    const sessionId = uuid();
    const base = { storeId: f.storeId, pairingId: f.pairingId };
    await asOrg(f.orgId, async (tx) => {
      await openStand(tx, f.counter, { ...base, sessionId, mode: 'dine_in', standId: st.id, headsCashier: cashier, openedAtDevice: nowIso() });
      await addLines(tx, f.counter, { ...base, sessionId, lines: [{ lineId: uuid(), menuItemId: f.menu.unli.itemId, variantId: f.menu.unli.variantId, qty: cashier, addedAtDevice: nowIso() }] });
    });
    return sessionId;
  }
  const count = (f: Fx, who: Awaited<ReturnType<typeof makeServer0240>>, sessionId: string, n: number) => asOrg(f.orgId, (tx) => confirmHeads(tx, who, { storeId: f.storeId, pairingId: null, sessionId, headsServer: n }));
  const heads = (sessionId: string) => sql<{ heads_server: number | null; heads_cashier: number }[]>`select heads_server, heads_cashier from table_sessions where id = ${sessionId}`.then((r) => r[0]!);

  it('the first count goes straight in; a different second count is refused in words and changes nothing; the same number again is a replay', async () => {
    const f = await fixture();
    const server = await makeServer0240(f);
    const s = await table(f, 2);
    expect(await count(f, server, s, 4)).toEqual({ wrote: true });
    expect(await heads(s)).toEqual({ heads_server: 4, heads_cashier: 2 });
    expect(await sentence(count(f, server, s, 6))).toBe('This table has already been counted. Ask the cashier to change it.'); // [mutant: lock removed -> 6 goes in]
    expect(await sentence(count(f, server, s, 1))).toBe('This table has already been counted. Ask the cashier to change it.'); // lower is refused too
    expect(await heads(s)).toEqual({ heads_server: 4, heads_cashier: 2 });
    expect(await count(f, server, s, 4)).toEqual({ wrote: false });
  });

  it('a count below the cashier\'s is accepted as a first count and the bill keeps the higher (raise-only)', async () => {
    const f = await fixture();
    const server = await makeServer0240(f);
    const s = await table(f, 5);
    expect(await count(f, server, s, 3)).toEqual({ wrote: true });
    const lines = await sql<{ qty: number }[]>`select qty from table_session_lines where session_id = ${s} and menu_item_id = ${f.menu.unli.itemId} and kitchen_status <> 'cancelled'`;
    expect(lines.reduce((n, l) => n + l.qty, 0)).toBe(5);
  });

  it('a table the manager unlocked is locked too: the server cannot raise it afterwards', async () => {
    const f = await fixture();
    const server = await makeServer0240(f);
    const s = await table(f, 2);
    await asOrg(f.orgId, (tx) => unlockHeads(tx, f.admin, { storeId: f.storeId, pairingId: null, sessionId: s, reason: 'No server was free' }));
    expect(await sentence(count(f, server, s, 9))).toMatch(/Ask the cashier to change it/);
    expect(await heads(s)).toEqual({ heads_server: 2, heads_cashier: 2 });
  });
});
