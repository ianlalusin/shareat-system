/**
 * Server-only helpers for the cutover screens. T-134.
 *
 * ⭐ Everything here is DERIVED on every read. There is no "wizard state" beyond the recorded
 * completions — the progress you see is the ledger's own answer, asked again.
 */
import { asc, and, eq } from 'drizzle-orm';
import { cutoverRepo, expensesRepo, itemsRepo, schema } from '@shareat/db';
import { countedStockValue, cutoverProgress, openingGaps, openingTieOut, type CutoverProgress, type OpeningGaps, type TieOut } from '@shareat/domain';
import type { OpeningDraft } from '@shareat/db';
import { withOrgPrincipal, type StoreOption } from '../expenses/lib';
import { toSheetItems, type SheetItem } from '@/components/stock-count/sheet-model';

export type { SheetItem } from '@/components/stock-count/sheet-model';

export { peso } from '../../lib/format';
export { withOrgPrincipal } from '../expenses/lib';
export type { StoreOption } from '../expenses/lib';

/**
 * T-454: the wizard asks about ACTIVE stores only. A closed store (Banay-Banay after 31 Dec 2026) is deactivated, and no
 * count, opening or per-store step is demanded of it. The expense screens keep their own all-stores `listStores`.
 */
export async function listStores(orgId: string): Promise<StoreOption[]> {
  return withOrgPrincipal(orgId, (tx) =>
    tx
      .select({ id: schema.stores.id, name: schema.stores.name, code: schema.stores.code })
      .from(schema.stores)
      .where(and(eq(schema.stores.orgId, orgId), eq(schema.stores.isActive, true)))
      .orderBy(asc(schema.stores.name)),
  );
}

/** The conversion date the double-counting guard measures "pre-cutover" against. */
export const CONVERSION_DATE = '2027-01-01';

export async function loadProgress(orgId: string, storeIds: string[]): Promise<CutoverProgress> {
  return withOrgPrincipal(orgId, (tx) => cutoverProgress(tx, orgId, storeIds));
}

export async function loadGaps(orgId: string): Promise<OpeningGaps> {
  return withOrgPrincipal(orgId, (tx) => openingGaps(tx, orgId, CONVERSION_DATE));
}

export async function countedValueFor(orgId: string, storeId: string): Promise<string> {
  return withOrgPrincipal(orgId, (tx) => countedStockValue(tx, orgId, storeId));
}

export const PHASE_TITLE: Record<string, string> = {
  A: 'Phase A — in the old system, during December',
  B: 'Phase B — the physical work, 31 December',
  C: 'Phase C — the switch, 1 January',
};

const KIND_LABEL: Record<string, string> = {
  verified: 'Checked automatically',
  attested: 'Stated by a person',
  performed: 'Run by the system',
};

/**
 * ⚠️ What the step actually is HERE, which is not always what it was declared.
 *
 * A1 and A2 are declared `verified`, and this database cannot verify them — the check is over v1
 * data v2 never holds. Rendering "Checked automatically · not machine-verifiable" side by side, as
 * the first cut did, is a contradiction a reader has to untangle. It says the true thing instead.
 */
export function kindLabel(kind: string, cannotVerifyHere?: string): string {
  if (kind === 'verified' && cannotVerifyHere) return 'Stated by a person';
  return KIND_LABEL[kind] ?? kind;
}

export async function loadOpeningDrafts(orgId: string): Promise<OpeningDraft[]> {
  return withOrgPrincipal(orgId, (tx) => cutoverRepo.openingDrafts(tx, orgId));
}

export interface PostableAccount {
  code: string;
  name: string;
  requiresParty: boolean;
}

/**
 * The accounts an opening figure can be entered against.
 *
 * ⛔ `3900` is excluded at the source, not just hidden: it is the other half of every figure, and
 * offering it in a dropdown is offering somebody a way to plug the difference to zero.
 */
export async function loadPostableAccounts(orgId: string): Promise<PostableAccount[]> {
  return withOrgPrincipal(orgId, (tx) => cutoverRepo.postableOpeningAccounts(tx, orgId));
}

// ---- T-390 S5: rooms, per-room count lines, the print sheet, the party picker, the tie-out panel ----------------------------

export interface RoomOption {
  id: string;
  code: string;
  name: string;
  isDefault: boolean;
}

/** The store's active rooms, default first. */
export async function loadRooms(orgId: string, storeId: string): Promise<RoomOption[]> {
  return withOrgPrincipal(orgId, (tx) => cutoverRepo.activeRoomsOf(tx, orgId, storeId));
}

export interface RoomCountRow {
  itemId: string;
  name: string;
  baseUnit: string;
  quantity: string | null;
  unitCost: string | null;
  costSource: string | null;
  countedBy: string | null;
  countedByName: string | null;
}

/**
 * One room's lines in the order of the printed sheet: every active stocked item (and any inactive one already counted), with THIS
 * ROOM's count (never the store total). DEF-630.
 */
export async function loadRoomCountSheet(orgId: string, storeId: string, roomId: string): Promise<RoomCountRow[]> {
  return withOrgPrincipal(orgId, async (tx) => {
    const byItem = await cutoverRepo.countsForRoom(tx, orgId, storeId, roomId);
    const items = await itemsRepo.listItems(tx, orgId, { stockedOnly: true, includeInactive: true });
    const categories = await expensesRepo.listCategories(tx, orgId);
    const categoryById = new Map(categories.map((c) => [c.id, c.category]));
    return toSheetItems(items, categoryById, new Set(byItem.keys())).map((i) => {
      const c = byItem.get(i.id);
      return {
        itemId: i.id,
        name: i.name,
        baseUnit: i.baseUnit,
        quantity: c?.quantity ?? null,
        unitCost: c?.unitCost ?? null,
        costSource: c?.costSource ?? null,
        countedBy: c?.countedBy ?? null,
        countedByName: c?.countedByName ?? null,
      };
    });
  });
}

export async function loadCountLock(orgId: string, storeId: string): Promise<{ byName: string; at: Date } | null> {
  return withOrgPrincipal(orgId, (tx) => cutoverRepo.openingCountLock(tx, orgId, storeId));
}

/** What the same items hold in the store's OTHER rooms, by item (shown beside the box, never typed into). */
export async function loadOtherRooms(orgId: string, storeId: string, roomId: string): Promise<Map<string, { room: string; quantity: string }[]>> {
  return withOrgPrincipal(orgId, async (tx) => {
    const by = new Map<string, { room: string; quantity: string }[]>();
    for (const r of await cutoverRepo.countsForStore(tx, orgId, storeId)) {
      if (r.locationId === roomId) continue;
      by.set(r.itemId, [...(by.get(r.itemId) ?? []), { room: r.locationName, quantity: r.quantity }]);
    }
    return by;
  });
}

/** Which items this room already has a line for. Ids only: the printed sheet stays blind. */
export async function countedItemIds(orgId: string, storeId: string, roomId: string): Promise<Set<string>> {
  return withOrgPrincipal(orgId, async (tx) => new Set((await cutoverRepo.countsForRoom(tx, orgId, storeId, roomId)).keys()));
}

/** Every active stocked item (the same set as the count screen), ordered by category then name. ⛔ No quantity is read: the sheet is a blind count. */
export async function loadSheetItems(orgId: string, also?: ReadonlySet<string>): Promise<SheetItem[]> {
  return withOrgPrincipal(orgId, async (tx) => {
    const [items, categories] = await Promise.all([
      itemsRepo.listItems(tx, orgId, { stockedOnly: true, includeInactive: true }),
      expensesRepo.listCategories(tx, orgId),
    ]);
    const categoryById = new Map(categories.map((c) => [c.id, c.category]));
    return toSheetItems(items, categoryById, also);
  });
}

export interface PartyOption {
  type: 'supplier' | 'customer';
  id: string;
  name: string;
}

/** The R12 party picker: suppliers and customers, by name. */
export async function loadPartyOptions(orgId: string): Promise<PartyOption[]> {
  return withOrgPrincipal(orgId, (tx) => cutoverRepo.partyOptions(tx, orgId));
}

export async function loadPendingShells(orgId: string): Promise<{ id: string; storeId: string; name: string }[]> {
  return withOrgPrincipal(orgId, (tx) => cutoverRepo.pendingAssetShells(tx, orgId));
}

export async function loadTieOut(orgId: string): Promise<TieOut> {
  return withOrgPrincipal(orgId, (tx) => openingTieOut(tx, orgId));
}

/** T-591 B: have the books been opened? Once they have, the count screen shows the figures and takes no more edits. */
export async function loadOpeningPosted(orgId: string): Promise<{ posted: boolean; entryDate: string | null }> {
  return withOrgPrincipal(orgId, (tx) => cutoverRepo.openingPosted(tx, orgId));
}
