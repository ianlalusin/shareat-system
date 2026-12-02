/**
 * T-669 S3 - the counts behind the "Set up this store menu" checklist (`packages/domain/src/stores/menu-setup.ts`). Read-only; the domain decides what each count means.
 * Every query filters by org AND store (RLS is the backstop). Nothing here is stored: the checklist is computed on every read.
 */
import { sql } from 'drizzle-orm';
import type { Tx } from '../client';

async function count(tx: Tx, query: ReturnType<typeof sql>): Promise<number> {
  const rows = await tx.execute<{ n: number }>(query);
  return Number(rows[0]?.n ?? 0);
}

/** Menu variants with a price in force NOW at the store: the latest offer of each (variant, channel, daypart) slot, effective already, and not withdrawn. */
export function countPricedVariants(tx: Tx, orgId: string, storeId: string): Promise<number> {
  return count(
    tx,
    sql`select count(distinct variant_id)::int as n from (
          select distinct on (variant_id, channel, daypart_id) variant_id, withdrawn
            from menu_offers
           where org_id = ${orgId} and store_id = ${storeId} and effective_from <= now()
           order by variant_id, channel, daypart_id, effective_from desc
        ) latest where not withdrawn`,
  );
}

export function countActiveDayparts(tx: Tx, orgId: string, storeId: string): Promise<number> {
  return count(tx, sql`select count(*)::int as n from menu_dayparts where org_id = ${orgId} and store_id = ${storeId} and status = 'active'`);
}

export function countActiveKitchenStations(tx: Tx, orgId: string, storeId: string): Promise<number> {
  return count(tx, sql`select count(*)::int as n from kitchen_stations where org_id = ${orgId} and store_id = ${storeId} and status = 'active'`);
}

export function countKitchenRoutes(tx: Tx, orgId: string, storeId: string): Promise<number> {
  return count(tx, sql`select count(*)::int as n from kitchen_routes where org_id = ${orgId} and store_id = ${storeId}`);
}

export function countActiveTables(tx: Tx, orgId: string, storeId: string): Promise<number> {
  return count(tx, sql`select count(*)::int as n from pos_stands where org_id = ${orgId} and store_id = ${storeId} and status = 'active'`);
}

/** Tablets paired now (not revoked) at the store. */
export function countLiveTablets(tx: Tx, orgId: string, storeId: string): Promise<number> {
  return count(tx, sql`select count(*)::int as n from pos_tablet_pairings where org_id = ${orgId} and store_id = ${storeId} and revoked_at is null`);
}
