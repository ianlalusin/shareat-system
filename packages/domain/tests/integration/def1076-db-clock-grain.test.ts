import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { toBusinessDate } from '@shareat/core/datetime';
import { dinerOrdersRepo, menuRepo, soldOutRepo, type Tx } from '@shareat/db';
import { asOrg, closeAll, fixture, type Fx } from './_fixtures/t525-pos';
import { newOption } from '../../../db/tests/integration/_fixtures/t401-menu';

afterAll(closeAll);

/** DEF-1076: the database clock is microseconds, a JS Date is milliseconds; a read "now" must not miss a row stamped earlier in the same millisecond. */

// inside the SAME millisecond as now(), after it (the back-dating guard accepts it)
const LATE = sql`date_trunc('milliseconds', now()) + interval '900 microseconds'`;

/** A transaction whose now() is 1-900 us into its millisecond, so LATE is at or after now() and a cut-down Date is before it. */
async function inLateMs<T>(orgId: string, work: (tx: Tx) => Promise<T>): Promise<T> {
  for (let i = 0; i < 200; i++) {
    const out = await asOrg(orgId, async (tx) => {
      const rows = (await tx.execute(sql`select (extract(microseconds from now())::bigint % 1000)::int as us`)) as unknown as { us: number }[];
      return rows[0]!.us >= 1 && rows[0]!.us <= 900 ? { value: await work(tx) } : null;
    });
    if (out) return out.value;
  }
  throw new Error('no transaction started inside the wanted part of a millisecond');
}

let f: Fx;
beforeAll(async () => {
  f = await fixture();
});

describe('DEF-1076 a read at dbNow sees what this millisecond wrote', () => {
  it('✅ a price, a withdrawal and a flavour price', async () => {
    const option = await newOption(f);
    await inLateMs(f.orgId, async (tx) => {
      await tx.execute(sql`insert into menu_offers (org_id, store_id, variant_id, channel, effective_from, amount, withdrawn, created_by)
        values (${f.orgId}, ${f.storeId}, ${f.menu.cola.variantId}, 'store', ${LATE}, 95, false, ${f.personId})`);
      await tx.execute(sql`insert into menu_offers (org_id, store_id, variant_id, channel, effective_from, withdrawn, created_by)
        values (${f.orgId}, ${f.storeId}, ${f.menu.pork.variantId}, 'store', ${LATE}, true, ${f.personId})`);
      await tx.execute(sql`insert into menu_option_offers (org_id, store_id, option_value_id, channel, effective_from, price_delta, created_by)
        values (${f.orgId}, ${f.storeId}, ${option.valueId}, 'store', ${LATE}, 15, ${f.personId})`);
      const at = await menuRepo.dbNow(tx);
      const offers = await menuRepo.offersInForce(tx, f.storeId, at);
      expect(offers.find((o) => o.variantId === f.menu.cola.variantId && o.channel === 'store')?.amount).toBe('95.00');
      expect(offers.find((o) => o.variantId === f.menu.pork.variantId && o.channel === 'store')?.withdrawn).toBe(true);
      const flavours = await menuRepo.optionOffersInForce(tx, f.storeId, at);
      expect(flavours.map((o) => o.optionValueId)).toContain(option.valueId);
    });
  });

  it('✅ a sold-out mark, at the clock staff confirm a phone order with', async () => {
    const today = toBusinessDate(new Date());
    await inLateMs(f.orgId, async (tx) => {
      await tx.execute(sql`insert into menu_sold_out (org_id, store_id, menu_item_id, business_date, set_by_person_id, set_at)
        values (${f.orgId}, ${f.storeId}, ${f.menu.cola.itemId}, ${today}, ${f.personId}, ${LATE})`);
      const marks = await soldOutRepo.activeMarks(tx, f.orgId, f.storeId, today, await dinerOrdersRepo.dbNow(tx));
      expect(marks.map((m) => m.menuItemId)).toContain(f.menu.cola.itemId);
    });
  });

  it('✅ the wall clock a usage plan is read at is never behind the database', async () => {
    await asOrg(f.orgId, async (tx) => {
      for (let i = 0; i < 50; i++) {
        const [before] = (await tx.execute(sql`select clock_timestamp()::text as t`)) as unknown as { t: string }[];
        const at = await menuRepo.clockNow(tx);
        const [r] = (await tx.execute(sql`select ${at.toISOString()}::timestamptz >= ${before!.t}::timestamptz as ok`)) as unknown as { ok: boolean }[];
        expect(r!.ok).toBe(true);
      }
    });
  });
});
