/**
 * T-672 S4b - `setOnlinePriceRuleBatch`: set the online price of many variants at one store in ONE transaction. Real PostgreSQL.
 * Each test says [kills: ...] the mutant it goes red on.
 */
import { afterAll, describe, expect, it } from 'vitest';

import { menuRepo } from '@shareat/db';
import { createDaypart, resolveOfferPrice, setMenuOffer, setOnlinePriceRuleBatch, type OnlineRule } from '@shareat/domain';

import { asOrg, attempt, auditCount, cast, expectSentence, rawItem, rawRule, sql, type Cast } from './_fixtures/t401-s2-menu';

afterAll(async () => {
  await sql.end({ timeout: 5 });
});

async function variant(c: Cast, name: string, store: string | null): Promise<string> {
  const { variantId } = await rawItem(c, 'a_la_carte', name);
  await rawRule(c, variantId);
  if (store !== null) await asOrg(c.orgId, (tx) => setMenuOffer(c.admin, { storeId: c.storeA, variantId, channel: 'store', amount: store }, tx));
  return variantId;
}
const batch = (c: Cast, variantIds: string[], rule: OnlineRule, who = c.admin, storeId = c.storeA) => asOrg(c.orgId, (tx) => setOnlinePriceRuleBatch(who, { storeId, variantIds, rule }, tx));
const later = () => new Date(Date.now() + 5000);
async function onlineAmount(c: Cast, variantId: string): Promise<string | null> {
  const rows = await asOrg(c.orgId, (tx) => menuRepo.offersInForce(tx, c.storeA, later()));
  const row = rows.find((r) => r.variantId === variantId && r.channel === 'online');
  if (!row) return null;
  const r = resolveOfferPrice(row);
  return 'amount' in r ? r.amount : null;
}
const onlineRows = async (c: Cast) => (await sql<{ n: number }[]>`select count(*)::int as n from menu_offers where org_id = ${c.orgId} and channel = 'online'`)[0]!.n;

describe('T-672 S4b setOnlinePriceRuleBatch', () => {
  it('Store price + 5 pesos on three variants: each online price is its own store price + 5, one audit row per variant [kills: one rule row for all / the amount not following each store price / audit skipped]', async () => {
    const c = await cast('s4b-peso');
    const [a, b, d] = [await variant(c, 'Coke', '150.00'), await variant(c, 'Sprite', '120.00'), await variant(c, 'Water', '40.50')];
    const before = await auditCount(c.orgId);
    const r = await batch(c, [a, b, d], { kind: 'pesos', amount: '5' });
    expect(r).toEqual({ changed: 3, unchanged: 0 });
    expect(await onlineAmount(c, a)).toBe('155.00');
    expect(await onlineAmount(c, b)).toBe('125.00');
    expect(await onlineAmount(c, d)).toBe('45.50');
    expect((await auditCount(c.orgId)) - before).toBe(3);
  });

  it('a percent rule, and a negative one: -1% of 100.00 is 99.00 [kills: sign dropped / percent treated as pesos]', async () => {
    const c = await cast('s4b-pct');
    const a = await variant(c, 'Beer', '100.00');
    await batch(c, [a], { kind: 'percent', percent: '-1' });
    expect(await onlineAmount(c, a)).toBe('99.00');
  });

  it('"Same as store" is a peso rule of 0.00 and FOLLOWS the store price when it changes [kills: a typed copy of today\'s price]', async () => {
    const c = await cast('s4b-same');
    const a = await variant(c, 'Juice', '60.00');
    await batch(c, [a], { kind: 'same' });
    expect(await onlineAmount(c, a)).toBe('60.00');
    await asOrg(c.orgId, (tx) => setMenuOffer(c.admin, { storeId: c.storeA, variantId: a, channel: 'store', amount: '70.00', effectiveFrom: new Date(Date.now() + 1000) }, tx));
    const rows = await asOrg(c.orgId, (tx) => menuRepo.offersInForce(tx, c.storeA, new Date(Date.now() + 6000)));
    const row = rows.find((x) => x.variantId === a && x.channel === 'online')!;
    expect(resolveOfferPrice(row)).toMatchObject({ amount: '70.00' });
  });

  it('ALL OR NOTHING: the second item has no store price, so the refusal names it and the first item is NOT written, nothing audited [kills: per-item commit / the sentence without the name]', async () => {
    const c = await cast('s4b-atomic');
    const a = await variant(c, 'Coke', '150.00');
    const b = await variant(c, 'Unpriced Tea', null);
    const d = await variant(c, 'Water', '40.00');
    const auditBefore = await auditCount(c.orgId);
    const rowsBefore = await onlineRows(c);
    const r = await attempt(() => batch(c, [a, b, d], { kind: 'pesos', amount: '5' }));
    expectSentence(r, 'batch with an unpriced item');
    expect((r.error as { userMessage: string }).userMessage).toContain('Unpriced Tea');
    expect((r.error as { userMessage: string }).userMessage).toContain('Nothing was changed');
    expect(await onlineRows(c)).toBe(rowsBefore);
    expect(await auditCount(c.orgId)).toBe(auditBefore);
    expect(await onlineAmount(c, a)).toBeNull();
  });

  it('a rule that takes a price below zero is refused naming the item, and the earlier items stay unwritten [kills: clamping to 0 / refusal without the item]', async () => {
    const c = await cast('s4b-neg');
    const a = await variant(c, 'Big', '100.00');
    const b = await variant(c, 'Cheap Candy', '3.00');
    const r = await attempt(() => batch(c, [a, b], { kind: 'pesos', amount: '-5' }));
    expectSentence(r, 'below zero');
    expect((r.error as { userMessage: string }).userMessage).toContain('Cheap Candy');
    expect(await onlineRows(c)).toBe(0);
  });

  it('a bundle package: "-5 pesos" is fine on the 100.00 main price but takes the 3.00 extra-guest price below zero, so it is refused naming the package [kills: the below-zero check ignoring extraHeadAmount]', async () => {
    const c = await cast('s4b-bundle');
    const { variantId } = await rawItem(c, 'package', 'Unli Bundle');
    await rawRule(c, variantId);
    await asOrg(c.orgId, (tx) => setMenuOffer(c.admin, { storeId: c.storeA, variantId, channel: 'store', amount: '100.00', bundleHeads: 2, extraHeadAmount: '3.00' }, tx));
    const r = await attempt(() => batch(c, [variantId], { kind: 'pesos', amount: '-5' }));
    expectSentence(r, 'bundle extra-guest below zero');
    expect((r.error as { userMessage: string }).userMessage).toContain('Unli Bundle');
    expect(await onlineRows(c)).toBe(0);
    expect((await batch(c, [variantId], { kind: 'pesos', amount: '-2' })).changed).toBe(1);
  });

  it('the SAME capability as one at a time: a person without set_menu_price at the store is refused before anything is written; a manager of another store too [kills: gate dropped / gate at the wrong store]', async () => {
    const c = await cast('s4b-auth');
    const a = await variant(c, 'Coke', '150.00');
    const staff = await attempt(() => batch(c, [a], { kind: 'pesos', amount: '5' }, c.staff));
    expect(staff.failed).toBe(true);
    // the gate is the FIRST statement: a person who may not price is refused by the capability even with nothing ticked (not told to tick something)
    const early = await attempt(() => batch(c, [], { kind: 'same' }, c.staff));
    expect((early.error as { userMessage?: string }).userMessage ?? early.message).not.toContain('Tick at least one');
    const elsewhere = await attempt(() => batch(c, [a], { kind: 'pesos', amount: '5' }, c.managerA, c.storeB));
    expect(elsewhere.failed).toBe(true);
    expect(await onlineRows(c)).toBe(0);
    expect((await batch(c, [a], { kind: 'pesos', amount: '5' }, c.managerA)).changed).toBe(1);
  });

  it('running it again with the same rule writes nothing new [kills: a fresh row (and audit) on every Apply]', async () => {
    const c = await cast('s4b-idem');
    const a = await variant(c, 'Coke', '150.00');
    await batch(c, [a], { kind: 'pesos', amount: '5' });
    const audit = await auditCount(c.orgId);
    expect(await batch(c, [a], { kind: 'pesos', amount: '5.00' })).toEqual({ changed: 0, unchanged: 1 });
    expect(await auditCount(c.orgId)).toBe(audit);
  });

  it('"Not online" withdraws the online row; the store row stays [kills: withdrawing the store price too]', async () => {
    const c = await cast('s4b-off');
    const a = await variant(c, 'Coke', '150.00');
    await batch(c, [a], { kind: 'pesos', amount: '5' });
    expect((await batch(c, [a], { kind: 'not_online' })).changed).toBe(1);
    expect(await onlineAmount(c, a)).toBeNull();
    const rows = await asOrg(c.orgId, (tx) => menuRepo.offersInForce(tx, c.storeA, later()));
    expect(rows.find((x) => x.variantId === a && x.channel === 'store')!.withdrawn).toBe(false);
  });

  it('an empty list, a duplicate and a bad figure are refused in words [kills: no validation]', async () => {
    const c = await cast('s4b-bad');
    const a = await variant(c, 'Coke', '150.00');
    expectSentence(await attempt(() => batch(c, [], { kind: 'same' })), 'empty');
    expectSentence(await attempt(() => batch(c, [a, a], { kind: 'same' })), 'duplicate');
    expectSentence(await attempt(() => batch(c, [a], { kind: 'pesos', amount: 'abc' })), 'figure');
    expectSentence(await attempt(() => batch(c, [a], { kind: 'percent', percent: '-100' })), 'percent');
  });

  it('DAYPARTS: a variant priced per menu hour gets one online rule per hour, and a non-super-admin is refused in words by the pairing rule [kills: one all-day online row under a dayparted store price / pairing bypass]', async () => {
    const c = await cast('s4b-dp');
    const dp = async (name: string, start: string, end: string) =>
      (await asOrg(c.orgId, (tx) => createDaypart(c.superAdmin, { storeId: c.storeA, name, days: [0, 1, 2, 3, 4, 5, 6], start, end }, tx))).id;
    const lunch = await dp('Lunch', '08:00', '16:00');
    const dinner = await dp('Dinner', '16:00', '23:00');
    const { variantId } = await rawItem(c, 'a_la_carte', 'Combo Meal');
    await rawRule(c, variantId);
    await asOrg(c.orgId, async (tx) => {
      await setMenuOffer(c.superAdmin, { storeId: c.storeA, variantId, channel: 'store', amount: '200.00', daypartId: lunch }, tx);
      await setMenuOffer(c.superAdmin, { storeId: c.storeA, variantId, channel: 'store', amount: '250.00', daypartId: dinner }, tx);
    });
    const refused = await attempt(() => batch(c, [variantId], { kind: 'pesos', amount: '10' }, c.manager));
    expectSentence(refused, 'dayparted online rule by a manager');
    expect((refused.error as { userMessage: string }).userMessage).toContain('time of day');
    expect(await onlineRows(c)).toBe(0);
    expect((await batch(c, [variantId], { kind: 'pesos', amount: '10' }, c.superAdmin)).changed).toBe(2);
    const rows = await sql<{ d: string | null }[]>`select daypart_id as d from menu_offers where variant_id = ${variantId} and channel = 'online' order by daypart_id`;
    expect(rows.map((r) => r.d).sort()).toEqual([lunch, dinner].sort());
  });
});
