/**
 * T-734 S4 follow-up (migration 0337): franchise_sales_daily counts a loyalty reward (4910) as a discount, exactly as it counts other_discount (4900).
 * A 1,000.00 sale with a 50.00 reward is net 950.00. Real PostgreSQL (TEST_DATABASE_URL, `_test` guard), as the franchisor through the definer function.
 * The licence twin (licence_sales_daily) is proven in packages/domain/tests/integration/t693-licensee.test.ts.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';

import { D0, addDays, callSales, franchiseWorld, sql, viaApp } from './_fixtures/t398-s6-franchise';

afterAll(async () => {
  await sql.end({ timeout: 5 });
});

describe('T-734 franchise net sales', () => {
  it('subtracts the loyalty reward like other_discount: gross 1000 - 50 reward = net 950 [kills: net ignores 4910]', async () => {
    const w = await franchiseWorld();
    const date = addDays(D0, 30);
    await sql.begin(async (tx) => {
      // The figure lock and the Z link belong to the day close; the owner connection skips them for this one insert.
      await tx`set local session_replication_role = replica`;
      await tx`
        insert into sales_days (org_id, store_id, business_date, status, source, pos_day_close_id, total_sales, unli_sales, ala_carte_sales, other_discount, loyalty_discount, cash_collected, created_by, submitted_by, submitted_at)
        values (${w.pg.orgId}, ${w.pg.storeId}, ${date}, 'submitted', 'pos_receipts', ${randomUUID()}, '1000.00', '1000.00', '0', '0', '50.00', '950.00', ${w.mgrPG.id}, ${w.mgrPG.id}, now())`;
    });
    const r = await viaApp({ org: w.l.orgId, person: w.ianL.id }, (tx) => callSales(tx, w.pg.orgId, date, date));
    expect(r.err).toBeUndefined();
    const rows = r.value!.filter((x) => x.row_kind === 'day');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ gross_sales: '1000.00', discounts: '50.00', net_sales: '950.00' });
  });

  it('T-801: subtracts a money voucher too: gross 1000 - 30 voucher - 50 reward = net 920 [kills: net ignores 4920]', async () => {
    const w = await franchiseWorld();
    const date = addDays(D0, 31);
    await sql.begin(async (tx) => {
      await tx`set local session_replication_role = replica`;
      await tx`
        insert into sales_days (org_id, store_id, business_date, status, source, pos_day_close_id, total_sales, unli_sales, ala_carte_sales, loyalty_discount, voucher_discount, cash_collected, created_by, submitted_by, submitted_at)
        values (${w.pg.orgId}, ${w.pg.storeId}, ${date}, 'submitted', 'pos_receipts', ${randomUUID()}, '1000.00', '1000.00', '0', '50.00', '30.00', '920.00', ${w.mgrPG.id}, ${w.mgrPG.id}, now())`;
    });
    const r = await viaApp({ org: w.l.orgId, person: w.ianL.id }, (tx) => callSales(tx, w.pg.orgId, date, date));
    expect(r.err).toBeUndefined();
    expect(r.value!.filter((x) => x.row_kind === 'day')[0]).toMatchObject({ discounts: '80.00', net_sales: '920.00' });
  });
});
