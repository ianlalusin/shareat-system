/**
 * T-533 S1 - the SQL behind the store POS mode switch (`packages/domain/src/pos/store-mode.ts`). docs/tasks/533-pos-lipa-switch.md R1.
 * The domain decides every rule; these only read and write. Every function takes the caller's transaction first and filters by org AND store; RLS is the backstop.
 * `pos_stores` grants UPDATE on mode, live_from, state_version, changed_by and changed_at only (migration 0238), which is exactly the set `setMode` writes.
 */
import { and, eq, gte, ne, sql } from 'drizzle-orm';
import { posStores, type PosStoreRow } from '../../schema/pos-v2';
import { salesDays } from '../../schema/sales-days';
import type { Tx } from '../client';

/** The store's switch row, locked FOR UPDATE until the transaction ends, or undefined when the store has none. */
export async function getForUpdate(tx: Tx, orgId: string, storeId: string): Promise<PosStoreRow | undefined> {
  const [row] = await tx
    .select()
    .from(posStores)
    .where(and(eq(posStores.orgId, orgId), eq(posStores.storeId, storeId)))
    .for('update');
  return row;
}

/** Create the store's switch row (mode `off`, state_version 0) unless one exists: a race for the first-ever row never raises a unique-key error. Returns the row and whether this call made it. */
export async function ensureOffRow(tx: Tx, input: { orgId: string; storeId: string; changedBy: string }): Promise<{ row: PosStoreRow; created: boolean }> {
  const [made] = await tx.insert(posStores).values({ ...input, mode: 'off', liveFrom: null }).onConflictDoNothing().returning();
  if (made) return { row: made, created: true };
  return { row: (await getForUpdate(tx, input.orgId, input.storeId))!, created: false };
}

/** Set the mode and live date (null unless live) and bump state_version in the same statement. Returns the new state_version. */
export async function setMode(
  tx: Tx,
  orgId: string,
  storeId: string,
  set: { mode: 'off' | 'test' | 'live'; liveFrom: string | null; changedBy: string },
): Promise<number> {
  const [row] = await tx
    .update(posStores)
    .set({ mode: set.mode, liveFrom: set.liveFrom, changedBy: set.changedBy, changedAt: sql`now()`, stateVersion: sql`${posStores.stateVersion} + 1` })
    .where(and(eq(posStores.orgId, orgId), eq(posStores.storeId, storeId)))
    .returning({ v: posStores.stateVersion });
  return row!.v;
}

/** The earliest business date on or after `date` that has a sales day of this store in any source and any status except voided, or undefined. */
export async function firstLiveSalesDayOnOrAfter(tx: Tx, orgId: string, storeId: string, date: string): Promise<string | undefined> {
  const [row] = await tx
    .select({ d: sql<string | null>`min(${salesDays.businessDate})::text` })
    .from(salesDays)
    .where(and(eq(salesDays.orgId, orgId), eq(salesDays.storeId, storeId), gte(salesDays.businessDate, date), ne(salesDays.status, 'voided')));
  return row?.d ?? undefined;
}

/** T-669: a store's refill timings, or undefined when the store has no switch row yet (the domain then answers the company defaults). */
export async function getRefillTimings(
  tx: Tx,
  orgId: string,
  storeId: string,
): Promise<{ cooldownSeconds: number; kitchenMinutes: number; firstServingMinutes: number; set: boolean } | undefined> {
  const [row] = await tx
    .select({
      cooldownSeconds: posStores.refillCooldownSeconds,
      kitchenMinutes: posStores.refillKitchenMinutes,
      firstServingMinutes: posStores.refillFirstServingMinutes,
      set: posStores.refillTimingsSet,
    })
    .from(posStores)
    .where(and(eq(posStores.orgId, orgId), eq(posStores.storeId, storeId)));
  return row;
}

/** T-669: write the three timings (the caller has locked the row via ensureOffRow) and mark them set; bumps state_version so a polling tablet picks them up. */
export async function setRefillTimings(
  tx: Tx,
  orgId: string,
  storeId: string,
  set: { cooldownSeconds: number; kitchenMinutes: number; firstServingMinutes: number; changedBy: string },
): Promise<void> {
  await tx
    .update(posStores)
    .set({
      refillCooldownSeconds: set.cooldownSeconds,
      refillKitchenMinutes: set.kitchenMinutes,
      refillFirstServingMinutes: set.firstServingMinutes,
      refillTimingsSet: true,
      changedBy: set.changedBy,
      changedAt: sql`now()`,
      stateVersion: sql`${posStores.stateVersion} + 1`,
    })
    .where(and(eq(posStores.orgId, orgId), eq(posStores.storeId, storeId)));
}

/** T-676: write the store's "cashier tablets signed in at once" (the caller has locked the row via ensureOffRow); bumps state_version so a polling tablet refreshes. */
export async function setMaxCashierSessions(tx: Tx, orgId: string, storeId: string, set: { limit: number; changedBy: string }): Promise<void> {
  await tx
    .update(posStores)
    .set({ maxCashierSessions: set.limit, changedBy: set.changedBy, changedAt: sql`now()`, stateVersion: sql`${posStores.stateVersion} + 1` })
    .where(and(eq(posStores.orgId, orgId), eq(posStores.storeId, storeId)));
}

/** T-727 (migration 0324): the STORE's diner-app switch. The caller has locked the row via ensureOffRow; the tablet does not poll this, so state_version is left alone. */
export async function setDinerAppEnabled(tx: Tx, orgId: string, storeId: string, set: { enabled: boolean; changedBy: string }): Promise<void> {
  await tx
    .update(posStores)
    .set({ dinerAppEnabled: set.enabled, changedBy: set.changedBy, changedAt: sql`now()` })
    .where(and(eq(posStores.orgId, orgId), eq(posStores.storeId, storeId)));
}

/** T-731 (migration 0327): the STORE's Google review link (null clears it). The caller has locked the row via ensureOffRow; the tablet does not poll this, so state_version is left alone. */
export async function setGoogleReviewUrl(tx: Tx, orgId: string, storeId: string, set: { url: string | null; changedBy: string }): Promise<void> {
  await tx
    .update(posStores)
    .set({ googleReviewUrl: set.url, changedBy: set.changedBy, changedAt: sql`now()` })
    .where(and(eq(posStores.orgId, orgId), eq(posStores.storeId, storeId)));
}
