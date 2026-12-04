/**
 * "Sold out today" on the POS. T-654 S2 (docs/tasks/654-social-inbox-and-sold-out.md).
 *
 * A cashier (or a manager) marks a menu item, or one size of it, sold out for the store's CURRENT business day; every tablet greys it within one poll (the mark bumps
 * `pos_stores.state_version`, the counter the 3-second poll watches, not the 5-minute snapshot) and the server refuses to add it to a table (`addLines`, `requestRefill`).
 *
 *  - The mark belongs to ONE business date (the store's own: `businessDateOf`, the POS day rule). Tomorrow is a new date with no row, so there is nothing to clear at day end and no cron.
 *  - Marking and clearing need `record_sale` AT THE STORE (the word that already takes orders there; a manager holds it by role). `authorize()` is the first statement of each.
 *  - Idempotent: marking twice, or clearing something not marked, writes nothing and bumps nothing.
 *  - Every change is audited (`menu.sold_out_set` / `menu.sold_out_cleared`) with ids and the item's name, never a person's details.
 *  - It is a fact about the DAY, not about stock: nothing here reads stock on hand, and the customer-facing drafter only ever sees "sold out today" (never a quantity).
 */
import { authorize, type Actor } from '@shareat/auth';
import { auditLogRepo, posV2Repo, soldOutRepo, type Tx } from '@shareat/db';
import { gone, refuse } from '../shared/refusal';
import { businessDateOf, uuidInput, type PosDeps } from './shared';

export interface SoldOutKey {
  readonly menuItemId: string;
  /** null = the whole item (every size). */
  readonly variantId: string | null;
}

/** The sentence a cashier or a diner-facing screen reads. */
export const soldOutSentence = (itemName: string): string => `${itemName} is sold out today.`;

/** True when the item is marked sold out whole, or this exact size is. A mark on one size never greys another. */
export function isSoldOut(marks: readonly SoldOutKey[], menuItemId: string, variantId: string | null | undefined): boolean {
  return marks.some((m) => m.menuItemId === menuItemId && (m.variantId === null || (variantId !== null && variantId !== undefined && m.variantId === variantId)));
}

/** The active marks of the store for its current business day (or, with `at`, for the day of that moment and the marks standing then). No authorization: the callers (the POS order path, the tablet's snapshot and poll, the drafter's tool) have their own. */
export async function soldOutToday(tx: Tx, orgId: string, storeId: string, deps?: PosDeps, at?: Date): Promise<{ businessDate: string; marks: SoldOutKey[] }> {
  // `at` is the moment of the EVENT (a sale's device time): the day it falls on, and only the marks set by then. Without it, the server's now.
  const businessDate = await businessDateOf(tx, orgId, storeId, deps, at);
  const rows = await soldOutRepo.activeMarks(tx, orgId, storeId, businessDate, at);
  return { businessDate, marks: rows.map((r) => ({ menuItemId: r.menuItemId, variantId: r.variantId })) };
}

async function resolveTarget(tx: Tx, orgId: string, input: { menuItemId: string; variantId?: string | null }): Promise<{ item: { id: string; name: string }; variantId: string | null; variantLabel: string | null }> {
  const menuItemId = uuidInput(input.menuItemId, 'The menu item');
  const item = await soldOutRepo.itemOf(tx, orgId, menuItemId);
  if (!item) throw gone(`pos: menu item ${menuItemId} not in org`, 'menu item');
  if (input.variantId === undefined || input.variantId === null || input.variantId === '') return { item, variantId: null, variantLabel: null };
  const variantId = uuidInput(input.variantId, 'The size');
  const variant = await soldOutRepo.variantOf(tx, orgId, variantId);
  if (!variant || variant.menuItemId !== item.id) throw refuse('pos: variant is not of this item', 'That size does not belong to this item.');
  return { item, variantId, variantLabel: variant.label };
}

export async function markSoldOut(
  tx: Tx,
  actor: Actor,
  input: { storeId: string; menuItemId: string; variantId?: string | null },
  deps?: PosDeps,
): Promise<{ wrote: boolean; businessDate: string }> {
  await authorize(tx, actor, 'record_sale', { storeId: input.storeId });
  const target = await resolveTarget(tx, actor.orgId, input);
  const businessDate = await businessDateOf(tx, actor.orgId, input.storeId, deps);
  const standing = await soldOutRepo.findActive(tx, actor.orgId, input.storeId, target.item.id, target.variantId, businessDate);
  // The system's own mark (zero stock) is not the staff's: when a person presses "Sold out" over it, the person takes it over. The auto row is cleared AS that person and a MANUAL row is
  // written, so the next stock-in (which only ever clears `auto_stock` rows) never un-sells what staff decided.
  if (standing && standing.reason !== 'auto_stock') return { wrote: false, businessDate };
  if (standing && !(await soldOutRepo.clearMark(tx, actor.orgId, standing.id, actor.personId))) return { wrote: false, businessDate };
  const saved = await soldOutRepo.insertMark(tx, { orgId: actor.orgId, storeId: input.storeId, menuItemId: target.item.id, variantId: target.variantId, businessDate, setByPersonId: actor.personId });
  // a second tablet marked the same thing at the same moment: it is marked, nothing more to write or announce
  if (!saved) return { wrote: false, businessDate };
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'menu.sold_out_set',
    storeId: input.storeId,
    entityId: saved.id,
    before: null,
    after: { menuItemId: target.item.id, itemName: target.item.name, variantId: target.variantId, variantLabel: target.variantLabel, businessDate, ...(standing ? { tookOverAutoMarkId: standing.id } : {}) },
    source: 'web',
  });
  await posV2Repo.bumpStateVersion(tx, actor.orgId, input.storeId);
  return { wrote: true, businessDate };
}

export async function clearSoldOut(
  tx: Tx,
  actor: Actor,
  input: { storeId: string; menuItemId: string; variantId?: string | null },
  deps?: PosDeps,
): Promise<{ wrote: boolean; businessDate: string }> {
  await authorize(tx, actor, 'record_sale', { storeId: input.storeId });
  const target = await resolveTarget(tx, actor.orgId, input);
  const businessDate = await businessDateOf(tx, actor.orgId, input.storeId, deps);
  const active = await soldOutRepo.findActive(tx, actor.orgId, input.storeId, target.item.id, target.variantId, businessDate);
  if (!active) return { wrote: false, businessDate };
  if (!(await soldOutRepo.clearMark(tx, actor.orgId, active.id, actor.personId))) return { wrote: false, businessDate };
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'menu.sold_out_cleared',
    storeId: input.storeId,
    entityId: active.id,
    before: { menuItemId: target.item.id, itemName: target.item.name, variantId: target.variantId, businessDate },
    after: null,
    source: 'web',
  });
  await posV2Repo.bumpStateVersion(tx, actor.orgId, input.storeId);
  return { wrote: true, businessDate };
}

export interface SoldOutLine {
  readonly menuItemId: string;
  readonly variantId: string | null;
  readonly itemName: string;
  readonly variantLabel: string | null;
  readonly storeId: string;
  readonly storeName: string;
  readonly businessDate: string;
}

/** Today's sold-out items of one store, with names, for the ERP's /menu screen. Needs `view_menu` (org scope) AND scope to the store, like the screen it feeds. */
export async function listSoldOutToday(tx: Tx, actor: Actor, input: { storeId: string }, deps?: PosDeps): Promise<SoldOutLine[]> {
  await authorize(tx, actor, 'view_menu', {});
  await authorize(tx, actor, 'record_sale', { storeId: input.storeId });
  const businessDate = await businessDateOf(tx, actor.orgId, input.storeId, deps);
  const rows = await soldOutRepo.activeViews(tx, actor.orgId, input.storeId, businessDate);
  return rows.map((r) => ({ menuItemId: r.menuItemId, variantId: r.variantId, itemName: r.itemName, variantLabel: r.variantLabel, storeId: r.storeId, storeName: r.storeName, businessDate: r.businessDate }));
}

/**
 * Clearing from a ROW of the ERP's items tab (T-672 S4). A size row shows "sold out" when its own size OR the whole item is marked (`isSoldOut`), so clearing it must clear
 * whichever mark is making it show: this size's mark, and, when the person marked the whole item, that one too. Returns `wrote: false` only when nothing was marked at all.
 */
export async function clearSoldOutForRow(
  tx: Tx,
  actor: Actor,
  input: { storeId: string; menuItemId: string; variantId?: string | null },
  deps?: PosDeps,
): Promise<{ wrote: boolean; businessDate: string }> {
  const own = await clearSoldOut(tx, actor, input, deps);
  const hasSize = input.variantId !== undefined && input.variantId !== null && input.variantId !== '';
  if (!hasSize) return own;
  const whole = await clearSoldOut(tx, actor, { storeId: input.storeId, menuItemId: input.menuItemId, variantId: null }, deps);
  return { wrote: own.wrote || whole.wrote, businessDate: own.businessDate };
}
