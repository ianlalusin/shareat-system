/**
 * T-797 s3 - the one-off fill in migration 0372, run from the FILE between its B0372 markers, on rows of two organisations. The domain
 * seeds the prices; the kept prices it wrote are cleared first, which is how a database looks before this release. Rolled back.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

import { createDaypart, setMenuOffer, withdrawMenuOffer, type SetMenuOfferInput } from '@shareat/domain';

import { asOrg, cast, rawItem, rawRule, sql, type Cast } from './_fixtures/t401-s2-menu';

afterAll(async () => {
  await sql.end({ timeout: 5 });
});

const MIGRATION = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..', '..', 'db', 'migrations', '0372_t797_kept_prices.sql');

function backfillBlock(): string[] {
  const text = readFileSync(MIGRATION, 'utf8');
  const begin = text.indexOf('-- B0372:begin');
  const end = text.indexOf('-- B0372:end');
  expect(begin).toBeGreaterThanOrEqual(0);
  expect(end).toBeGreaterThan(begin);
  return text.slice(begin, end).split('--> statement-breakpoint').map((s) => s.trim()).filter(Boolean);
}

class Rollback extends Error {}

async function item(c: Cast, type: 'a_la_carte' | 'package' = 'a_la_carte') {
  const i = await rawItem(c, type);
  await rawRule(c, i.variantId);
  return i.variantId;
}
const set = (c: Cast, variantId: string, channel: 'store' | 'online', over: Partial<SetMenuOfferInput> = {}) =>
  asOrg(c.orgId, (tx) => setMenuOffer(c.superAdmin, { storeId: c.storeA, variantId, channel, ...(over.pricingMode ? {} : { amount: '100.00' }), ...over }, tx));
const off = (c: Cast, variantId: string, channel: 'store' | 'online') =>
  asOrg(c.orgId, (tx) => withdrawMenuOffer(c.superAdmin, { storeId: c.storeA, variantId, channel }, tx));
const later = () => new Date(Date.now() + 86_400_000);

describe('the 0372 backfill', () => {
  it('fills the right rows of two organisations and only those, and keeps every other column of an existing rule row', async () => {
    const a = await cast('t797bf-a');
    const b = await cast('t797bf-b');
    const expected = new Map<string, [string | null, string | null]>();

    const storeOnly = await item(a);
    await set(a, storeOnly, 'store');
    expected.set(storeOnly, [null, '100.00']);

    const onlineOnly = await item(a);
    await set(a, onlineOnly, 'online', { amount: '120.00' });
    expected.set(onlineOnly, ['120.00', null]);

    const sameAsStore = await item(a);
    await set(a, sameAsStore, 'store');
    await set(a, sameAsStore, 'online', { pricingMode: 'percent_markup', markupPercent: '0' });
    await off(a, sameAsStore, 'online');
    expected.set(sameAsStore, [null, '100.00']);

    const existingRule = await item(a);
    await set(a, existingRule, 'store');
    expected.set(existingRule, [null, '100.00']);

    const both = await item(a);
    await set(a, both, 'store');
    await set(a, both, 'online', { amount: '140.00' });

    const hadOnline = await item(a);
    await set(a, hadOnline, 'online', { amount: '140.00' });
    await off(a, hadOnline, 'online');
    await set(a, hadOnline, 'store');

    const scheduledOther = await item(a);
    await set(a, scheduledOther, 'store');
    await set(a, scheduledOther, 'online', { effectiveFrom: later() });

    const offBoth = await item(a);
    await set(a, offBoth, 'store');
    await off(a, offBoth, 'store');

    const pkg = await item(a, 'package');
    await set(a, pkg, 'store');

    const lunch = await asOrg(a.orgId, (tx) => createDaypart(a.superAdmin, { storeId: a.storeA, name: 'Lunch', days: [1], start: '10:00', end: '14:00' }, tx));
    const byHour = await item(a);
    await set(a, byHour, 'store', { daypartId: lunch.id });

    const offByHour = await item(a);
    await set(a, offByHour, 'store', { daypartId: lunch.id });
    await asOrg(a.orgId, (tx) => withdrawMenuOffer(a.superAdmin, { storeId: a.storeA, variantId: offByHour, channel: 'store', daypartId: lunch.id }, tx));
    await set(a, offByHour, 'online');

    const offBundle = await item(a);
    await set(a, offBundle, 'store', { amount: '900.00', bundleHeads: 3, extraHeadAmount: '200.00' });
    await off(a, offBundle, 'store');
    await set(a, offBundle, 'online');

    const liveRule = await item(a);
    await set(a, liveRule, 'store');
    await set(a, liveRule, 'online', { pricingMode: 'fixed_markup', fixedMarkupAmount: '5' });

    const otherOrg = await item(b);
    await set(b, otherOrg, 'store', { amount: '200.00' });
    expected.set(otherOrg, [null, '200.00']);

    const orgs = [a.orgId, b.orgId];
    await sql`delete from menu_variant_pricing_rules where org_id in ${sql(orgs)}`;
    await sql`insert into menu_variant_pricing_rules (org_id, store_id, variant_id, manual_cost, inherit_main_price, updated_by)
      values (${a.orgId}, ${a.storeA}, ${existingRule}, 55, false, ${a.admin.personId})`;

    let rows: { variant_id: string; store: string | null; online: string | null; updated_by: string; cost: string | null; inherit: boolean }[] = [];
    await sql
      .begin(async (t) => {
        for (const statement of backfillBlock()) await t.unsafe(statement);
        rows = await t`select variant_id, kept_store_price::text as store, kept_online_price::text as online, updated_by, manual_cost::text as cost, inherit_main_price as inherit
          from menu_variant_pricing_rules where org_id in ${t(orgs)}`;
        throw new Rollback();
      })
      .catch((e: unknown) => {
        if (!(e instanceof Rollback)) throw e;
      });

    const filled = new Map(rows.filter((r) => r.store !== null || r.online !== null).map((r) => [r.variant_id, [r.store, r.online]]));
    expect(filled).toEqual(expected);
    expect(rows.find((r) => r.variant_id === existingRule)).toMatchObject({ cost: '55.00', inherit: false, updated_by: a.superAdmin.personId });
    expect(rows.find((r) => r.variant_id === otherOrg)!.updated_by).toBe(b.superAdmin.personId);
  });
});
