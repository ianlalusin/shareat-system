/**
 * T-778 WO-6a - the online ordering settings save, the "what customers see" read and the a-la-carte-only online price, on real PostgreSQL.
 * MUTANT INDEX: the capability check dropped; the wallet check dropped; the wallet number put in the audit row; the stale check or the no-change check removed.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { AuthorizationError } from '@shareat/auth';
import { RefusalError } from '@shareat/db';
import { getOnlineSettings, listOnlineShopRows, setOnlinePriceRuleBatch, setMenuOffer, setOnlineSettings, ONLINE_SETTINGS_DEFAULTS, type OnlineSettings } from '@shareat/domain';
import { asOrg, closeAll, fixture, sql, type Fx } from './_fixtures/t525-pos';

afterAll(closeAll);

const NUMBER = '0917-000-4321';
type Values = Partial<Record<keyof OnlineSettings, unknown>>;

const load = (f: Fx, who: Fx['admin'] = f.admin) => asOrg(f.orgId, (tx) => getOnlineSettings(tx, who, { storeId: f.storeId }));
/** A form post: what was loaded, with some boxes retyped. A manager's locked wallet boxes are not posted. */
async function save(f: Fx, who: Fx['admin'], edits: Values, o: { original?: Values; lockedWallet?: boolean } = {}) {
  const original: Values = o.original ?? (await load(f, who));
  const values: Values = { ...original, ...edits };
  if (o.lockedWallet) {
    delete values.walletName;
    delete values.walletNumber;
  }
  return asOrg(f.orgId, (tx) => setOnlineSettings(tx, who, { storeId: f.storeId, values, original }));
}
const rows = (f: Fx) => sql<{ delivery_fee: string | null; prep_minutes: number; wallet_number: string | null; closes_at: string | null; delivery_radius_km: string | null; updated_by: string }[]>`
  select delivery_fee, prep_minutes, wallet_number, closes_at, delivery_radius_km, updated_by from site_store_settings where org_id = ${f.orgId}`;
const audits = (f: Fx) => sql<{ before: Record<string, unknown>; after: Record<string, unknown> }[]>`
  select before, after from audit_log where org_id = ${f.orgId} and action = 'online_ordering.settings_set' order by occurred_at, id`;
async function sentence(p: Promise<unknown>): Promise<string> {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err, 'expected a refusal').toBeInstanceOf(RefusalError);
  return (err as RefusalError).userMessage;
}

describe('T-778 WO-6a - online ordering settings', () => {
  it('a store with no row shows the defaults; staff, a manager of another store and a stranger are refused every function and nothing is written', async () => {
    const f = await fixture();
    expect(await load(f)).toEqual({ ...ONLINE_SETTINGS_DEFAULTS, hasRow: false });
    const stranger = { orgId: f.orgId, personId: globalThis.crypto.randomUUID() };
    for (const who of [f.counter, f.managerOther, stranger]) {
      await expect(load(f, who)).rejects.toBeInstanceOf(AuthorizationError);
      await expect(save(f, who, { prepMinutes: '45' }, { original: ONLINE_SETTINGS_DEFAULTS })).rejects.toBeInstanceOf(AuthorizationError);
      await expect(asOrg(f.orgId, (tx) => listOnlineShopRows(tx, who, { storeId: f.storeId }))).rejects.toBeInstanceOf(AuthorizationError);
    }
    expect(await rows(f)).toHaveLength(0);
    expect(await audits(f)).toHaveLength(0);
  });

  it('the first save that changes something makes the row and audits before and after; a save that changes nothing writes nothing, with or without a row', async () => {
    const f = await fixture();
    expect(await save(f, f.manager, {})).toEqual({ outcome: 'unchanged' });
    expect(await rows(f)).toHaveLength(0);
    expect(await save(f, f.manager, { deliveryFee: '50', deliveryOn: true, opensAt: '17:00', closesAt: '02:00' })).toEqual({ outcome: 'changed' });
    expect(await rows(f)).toMatchObject([{ delivery_fee: '50.00', closes_at: '02:00:00', updated_by: f.manager.personId }]);
    expect(await audits(f)).toEqual([
      { before: { opensAt: '', closesAt: '', deliveryFee: '', deliveryOn: false }, after: { opensAt: '17:00', closesAt: '02:00', deliveryFee: '50.00', deliveryOn: true } },
    ]);
    expect(await save(f, f.manager, { deliveryFee: '50', prepMinutes: '30' })).toEqual({ outcome: 'unchanged' });
    expect(await audits(f)).toHaveLength(1);
  });

  it('a manager may not change the wallet name or number, and may save the rest', async () => {
    const f = await fixture();
    await save(f, f.admin, { walletName: 'Test Wallet', walletNumber: NUMBER });
    for (const edit of [{ walletNumber: '0999-111-2222' }, { walletName: 'Someone Else' }, { walletNumber: '' }]) {
      await expect(save(f, f.manager, { ...edit, prepMinutes: '50' })).rejects.toBeInstanceOf(AuthorizationError);
    }
    expect(await rows(f)).toMatchObject([{ wallet_number: NUMBER, prep_minutes: 30 }]);
    expect(await save(f, f.manager, { prepMinutes: '50' }, { lockedWallet: true })).toEqual({ outcome: 'changed' });
    expect(await rows(f)).toMatchObject([{ wallet_number: NUMBER, prep_minutes: 50 }]);
  });

  it('the audit row says "changed" for the wallet and never holds the number', async () => {
    const f = await fixture();
    await save(f, f.admin, { walletName: 'Test Wallet', walletNumber: NUMBER });
    await save(f, f.admin, { walletNumber: '0999-111-2222' });
    const log = await audits(f);
    expect(log[1]).toEqual({ before: { walletNumber: 'changed' }, after: { walletNumber: 'changed' } });
    const text = JSON.stringify(log);
    for (const secret of [NUMBER, '0999-111-2222', 'Test Wallet']) expect(text).not.toContain(secret);
  });

  it('a save from an older page is refused, with a row and without one', async () => {
    const f = await fixture();
    const before = await load(f);
    await save(f, f.admin, { prepMinutes: '40' });
    expect(await sentence(save(f, f.admin, { prepMinutes: '55' }, { original: before }))).toBe('Someone changed this. Reload the page.');
    const second = await load(f);
    await save(f, f.admin, { prepMinutes: '45' });
    expect(await sentence(save(f, f.manager, { minOrder: '100' }, { original: second }))).toBe('Someone changed this. Reload the page.');
    expect(await rows(f)).toMatchObject([{ prep_minutes: 45 }]);
    expect(await audits(f)).toHaveLength(2);
  });

  it('two people saving at once: one wins, the other is told to reload (no row yet, then with a row)', async () => {
    const f = await fixture();
    for (const round of [['40', '41'], ['50', '51']]) {
      const original = await load(f);
      const results = await Promise.allSettled(round.map((prepMinutes) => save(f, f.admin, { prepMinutes }, { original })));
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const lost = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
      expect((lost.reason as RefusalError).userMessage).toBe('Someone changed this. Reload the page.');
    }
    expect(await audits(f)).toHaveLength(2);
  });

  it('says each rule in a plain sentence before the database does', async () => {
    const f = await fixture();
    const said = (edit: Values) => sentence(save(f, f.admin, edit));
    expect(await said({ deliveryOn: true })).toBe('Type a delivery fee before you turn delivery on.');
    expect(await said({ deliveryRadiusKm: '5' })).toBe('A delivery radius needs the map position. Type the latitude and longitude.');
    expect(await said({ opensAt: '10:00' })).toBe('Type both the opening and the closing time, or leave both empty.');
    expect(await said({ opensAt: '10:00', closesAt: '10:00' })).toBe('The opening and closing time cannot be the same.');
    expect(await said({ lat: '14.5' })).toBe('Type both the latitude and the longitude, or leave both empty.');
    expect(await said({ deliveryRadiusKm: '0', lat: '14.5', lng: '121' })).toContain('above 0 km');
    expect(await said({ deliveryFee: '-1' })).toMatch(/delivery fee/i);
    expect(await said({ minOrder: '0' })).toBe('The minimum order must be above 0. Leave it empty for no minimum.');
    expect(await said({ prepMinutes: '4' })).toBe('Preparation minutes must be a whole number from 5 to 240.');
    expect(await said({ openMode: 'maybe' })).toBe('Choose Auto, Open or Closed.');
    expect(await rows(f)).toHaveLength(0);
    expect(await save(f, f.admin, { deliveryOn: true, deliveryFee: '0' })).toEqual({ outcome: 'changed' });
    expect(await rows(f)).toMatchObject([{ delivery_fee: '0.00', delivery_radius_km: null }]);
  });

  it('what customers see: a la carte items only, on with the online price or off with the reason', async () => {
    const f = await fixture();
    const [pork] = await sql<{ id: string; item: string }[]>`
      select v.id, i.id as item from menu_item_variants v join menu_items i on i.id = v.menu_item_id where i.org_id = ${f.orgId} and i.name like 'Pork belly%'`;
    await asOrg(f.orgId, (tx) => setMenuOffer(f.admin, { storeId: f.storeId, variantId: pork!.id, channel: 'online', amount: '265' }, tx));
    const shop = await asOrg(f.orgId, (tx) => listOnlineShopRows(tx, f.manager, { storeId: f.storeId }));
    expect(shop.find((r) => r.name.startsWith('Pork belly'))).toMatchObject({ itemId: pork!.item, on: true, reason: null, prices: [{ price: '265.00' }] });
    expect(shop.find((r) => r.name.startsWith('Cola'))).toMatchObject({ on: false, reason: 'No online price', prices: [] });
    expect(shop.filter((r) => /Unli Grill|Rice refill/.test(r.name))).toEqual([]);
  });

  it('the online price batch refuses a package and changes nothing', async () => {
    const f = await fixture();
    const [unli] = await sql<{ id: string }[]>`
      select v.id from menu_item_variants v join menu_items i on i.id = v.menu_item_id where i.org_id = ${f.orgId} and i.name like 'Unli Grill%'`;
    const said = await sentence(asOrg(f.orgId, (tx) => setOnlinePriceRuleBatch(f.admin, { storeId: f.storeId, variantIds: [unli!.id], rule: { kind: 'same' } }, tx)));
    expect(said).toContain('Only a la carte items have an online price. Nothing was changed.');
    expect((await sql<{ n: number }[]>`select count(*)::int n from menu_offers where org_id = ${f.orgId} and channel = 'online'`)[0]!.n).toBe(0);
  });
});
