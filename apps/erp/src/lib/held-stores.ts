/**
 * T-435 / bible row 353 - the stores `actor` may see on a personal-data page: `scopedStores` (the one store rule shared with
 * the reports), kept where `can()` passes for ANY of `capabilities`. Never throws (a refused page is a card, DEF-189).
 *
 * Its own file so a page test can stub `scopedStores` and `can` without stubbing this.
 */
import { can, type Actor, type Capability } from '@shareat/auth';
import { schema, type Tx } from '@shareat/db';
import { asc, eq } from 'drizzle-orm';
import { blockedAtStore, isOrgWideRole } from './can-read-at-store';
import { scopedStores, type StoreOption } from '../app/reports/lib';

export async function heldStoresFor(
  tx: Tx,
  actor: Actor,
  capabilities: readonly Capability[],
  opts: { includeRetired?: boolean } = {},
): Promise<StoreOption[]> {
  const { stores } = await scopedStores(tx, actor, opts);
  const out: StoreOption[] = [];
  for (const s of stores) {
    for (const cap of capabilities) {
      if (await can(tx, actor, cap, { storeId: s.id })) {
        out.push(s);
        break;
      }
    }
  }
  return out;
}

/**
 * The stores where `actor` holds one of `capabilities` (closed stores included). An org-wide role (admin, super_admin) is never store-filtered on a read, whatever
 * its scope rows say (T-577 round 3), so it gets every store EXCEPT one where a per-person block removes every word (T-688 audit M2); anyone else gets the stores
 * where one of the words is held (`includeRetired`: only where they have a scope row, as `can()` does). Shared by `routeStores` and pages with their own store list.
 */
export async function heldStoresIncludingClosed(tx: Tx, actor: Actor, capabilities: readonly Capability[]): Promise<StoreOption[]> {
  if (!(await isOrgWideRole(tx, actor))) return heldStoresFor(tx, actor, capabilities, { includeRetired: true });
  const all = await tx
    .select({ id: schema.stores.id, name: schema.stores.name, code: schema.stores.code })
    .from(schema.stores)
    .where(eq(schema.stores.orgId, actor.orgId))
    .orderBy(asc(schema.stores.name));
  const held: StoreOption[] = [];
  for (const st of all) if (!(await blockedAtStore(tx, actor, st.id, capabilities))) held.push(st);
  return held;
}

/**
 * T-577 (DEF-834) - the store ids a LIST page may show: where `actor` holds one of `capabilities`. `undefined` means EVERY store of the org (the
 * viewer is not store-limited), so the caller skips filtering and per-store sums altogether. Built on `heldStoresFor`, the one store rule.
 * ⛔ An org-wide role (admin, super_admin) is ALWAYS `undefined`, retired stores included, whatever its scope rows say (they only cover stores that
 * were active at appointment, so filtering would hide a retired store's debt). Everyone else: retired stores count (`includeRetired`) only where
 * the actor has a scope row, the same rule `can()` applies on a detail page.
 */
export async function heldStoreIdsOrAll(tx: Tx, actor: Actor, capabilities: readonly Capability[]): Promise<readonly string[] | undefined> {
  if (await isOrgWideRole(tx, actor)) {
    // T-688 audit M2: still every store UNLESS a per-person block removes some (then the explicit list, so a blocked admin's list omits that store).
    const everyStore = await tx.select({ id: schema.stores.id }).from(schema.stores).where(eq(schema.stores.orgId, actor.orgId));
    const open: string[] = [];
    for (const st of everyStore) if (!(await blockedAtStore(tx, actor, st.id, capabilities))) open.push(st.id);
    return open.length === everyStore.length ? undefined : open;
  }
  const held = await heldStoresFor(tx, actor, capabilities, { includeRetired: true });
  const total = await tx.select({ id: schema.stores.id }).from(schema.stores).where(eq(schema.stores.orgId, actor.orgId));
  return held.length >= total.length ? undefined : held.map((s) => s.id);
}
