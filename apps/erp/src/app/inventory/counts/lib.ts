/**
 * Server-only reads for the physical-count screens — T-169 / DEF-135 (2026-09-03).
 *
 * ⚠️ **Reads only.** Every rule here — the freeze, who may open or commit, the missing-item
 * refusal — lives in `packages/domain/src/stock/count-workflow.ts` and is enforced there. This
 * file just shapes what a `page.tsx` needs to render.
 */
import { countSessionsRepo, cutoverRepo, expensesRepo, itemsRepo } from '@shareat/db';
import { toSheetItems, type SheetItem } from '@/components/stock-count/sheet-model';
import type { Actor } from '@shareat/auth';
import { countTimeLimits, isFrozenBySessions, waitingView, type CountTimeLimits } from '@shareat/domain';
import { listStores, withOrgPrincipal } from '../../expenses/lib';

export { listStores, withOrgPrincipal };
export type { StoreOption } from '../../expenses/lib';

export interface RegisterLocation {
  readonly id: string;
  readonly name: string;
  readonly frozen: boolean;
}

export interface RegisterSessionRow {
  readonly id: string;
  readonly status: string;
  readonly countedOn: string;
  readonly note: string | null;
  readonly openedByName: string;
  readonly openedAt: Date;
  readonly expiresAt: Date | null;
  /** Past its time limit by the database clock but not yet swept. */
  readonly expired: boolean;
  readonly closedAt: Date | null;
  readonly locations: readonly { id: string; name: string }[];
  readonly lineCount: number;
}

export interface CountsRegister {
  /** The business rules for a count's time limit: what the Open form starts at and its ceiling. */
  readonly limits: CountTimeLimits;
  readonly locations: readonly RegisterLocation[];
  /** Counts in progress: always all of them, whatever their date. */
  readonly inProgress: readonly RegisterSessionRow[];
  /** Finished counts: one page (50) of the date range. */
  readonly finished: { readonly rows: readonly RegisterSessionRow[]; readonly total: number; readonly page: number; readonly pageSize: number };
}

/** The register: this store's active rooms (with a live "frozen" badge) and its count sessions,
 *  newest first. `orgId` is the ACTOR's org (never derived from the store row itself) — the same
 *  RLS-principal shape every other T-172-era screen uses. */
export async function countsRegister(orgId: string, storeId: string, filter: { page: number; from?: string; to?: string }): Promise<CountsRegister> {
  return withOrgPrincipal(orgId, async (tx) => {
    const [active, progress, done] = await Promise.all([
      countSessionsRepo.listActiveLocationsLike(tx, storeId),
      countSessionsRepo.listCountSessionsPage(tx, storeId, { group: 'progress' }),
      countSessionsRepo.listCountSessionsPage(tx, storeId, { group: 'finished', ...filter }),
    ]);
    const sessions = [...progress.rows, ...done.rows];

    const locationIds = active.map((l) => l.id);
    const freezing = await countSessionsRepo.freezingSessionsFor(tx, locationIds);
    const locations = active.map((l) => ({ id: l.id, name: l.name, frozen: isFrozenBySessions(freezing, l.id) }));

    const names = await countSessionsRepo.personNamesById(tx, sessions.map((s) => s.openedBy));

    const shape = (s: (typeof sessions)[number]): RegisterSessionRow => ({
      id: s.id,
      status: s.status,
      countedOn: s.countedOn,
      note: s.note,
      openedByName: names.get(s.openedBy) ?? 'Someone',
      openedAt: s.openedAt,
      expiresAt: s.expiresAt,
      expired: s.expired,
      closedAt: s.closedAt,
      locations: s.locations,
      lineCount: s.lineCount,
    });
    return {
      limits: await countTimeLimits(tx, orgId),
      locations,
      inProgress: progress.rows.map(shape),
      finished: { rows: done.rows.map(shape), total: done.total, page: done.page, pageSize: done.pageSize },
    };
  });
}

// -----------------------------------------------------------------------------------------
// The count sheet — one session's detail
// -----------------------------------------------------------------------------------------

export interface SheetLine {
  /** count_lines.id once something has been typed against this row; `null` for a row not counted yet. */
  readonly id: string | null;
  readonly itemId: string;
  readonly itemCode: string;
  readonly itemName: string;
  readonly baseUnit: string;
  readonly locationId: string;
  readonly locationName: string;
  /** From the ledger — `null` for a line the sheet did not expect (an "extra" find). */
  readonly ledgerQuantity: string | null;
  /** What was typed, if anything yet. */
  readonly countedQuantity: string | null;
  /** Only set once the session has been committed. */
  readonly expectedQuantity: string | null;
  readonly variance: string | null;
  readonly movementId: string | null;
}

export interface CountSessionDetail {
  readonly id: string;
  readonly orgId: string;
  readonly storeId: string;
  readonly storeName: string;
  readonly status: string;
  readonly countedOn: string;
  readonly note: string | null;
  readonly committedAt: Date | null;
  readonly journalEntryId: string | null;
  readonly openedByName: string;
  readonly openedAt: Date;
  readonly expiresAt: Date | null;
  readonly expired: boolean;
  readonly closedByName: string | null;
  readonly closedAt: Date | null;
  readonly locations: readonly { id: string; name: string }[];
  /** Expected items merged with whatever has already been typed against them. */
  readonly sheet: readonly SheetLine[];
  /** Items counted that the ledger did NOT expect in this room — a real find, not a mistake. */
  readonly extras: readonly SheetLine[];
  /** The one item list of each room: the screen types down it and the paper sheet prints it. */
  readonly rooms: readonly CountRoom[];
}

export interface CountRoomItem extends SheetItem {
  /** On the books in this room now; `null` when the books show none. */
  readonly books: string | null;
  readonly counted: string | null;
  readonly countedBy: string | null;
  readonly countedByName: string | null;
}

export interface CountRoom {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly items: readonly CountRoomItem[];
}


/** ⚠️ `orgId` is the ACTOR's org, not derived from the row — a session id from another org
 *  resolves to "not found" under this org's RLS principal rather than ever being read. */
export async function getCountSessionDetail(actor: Actor, id: string): Promise<CountSessionDetail | undefined> {
  const orgId = actor.orgId;
  return withOrgPrincipal(orgId, async (tx) => {
    const session = await countSessionsRepo.getCountSession(tx, orgId, id);
    if (!session || session.orgId !== orgId) return undefined;

    const locationIds = session.locations.map((l) => l.id);
    // T-785: the books figure of goods still waiting is theirs to count, not to read.
    const view = await waitingView(tx, actor, session.storeId);
    const hidden = (itemId: string, locationId: string) => view.hiddenItems.has(itemId) && view.waiting.get(itemId)?.receivingId === locationId;
    // `includeInactive`: an inactive item the books still show (or someone already counted) stays on the list.
    const [expected, lines, resolvedStoreName, itemRows, categories, storeRooms] = await Promise.all([
      countSessionsRepo.expectedItemsAt(tx, locationIds),
      countSessionsRepo.listCountLines(tx, id),
      countSessionsRepo.storeName(tx, session.storeId),
      itemsRepo.listItems(tx, session.orgId, { includeInactive: true, stockedOnly: true }),
      expensesRepo.listCategories(tx, session.orgId),
      cutoverRepo.activeRoomsOf(tx, session.orgId, session.storeId),
    ]);

    const names = await countSessionsRepo.personNamesById(
      tx,
      [session.openedBy, session.closedBy, ...lines.map((l) => l.countedBy)].filter((x): x is string => Boolean(x)),
    );
    const categoryById = new Map(categories.map((c) => [c.id, c.category]));
    const roomCode = new Map(storeRooms.map((r) => [r.id, r.code]));
    const rooms: CountRoom[] = session.locations.map((room) => {
      const booked = new Map(expected.filter((e) => e.locationId === room.id).map((e) => [e.itemId, e.quantity]));
      const counted = new Map(lines.filter((l) => l.locationId === room.id).map((l) => [l.itemId, l]));
      const present = new Set([...booked.keys(), ...counted.keys()]);
      return {
        id: room.id,
        code: roomCode.get(room.id) ?? '',
        name: room.name,
        items: toSheetItems(itemRows, categoryById, present).map((i) => {
          const line = counted.get(i.id);
          return {
            ...i,
            books: hidden(i.id, room.id) ? 'Waiting' : (booked.get(i.id) ?? null),
            counted: line?.countedQuantity ?? null,
            countedBy: line?.countedBy ?? null,
            countedByName: line ? (names.get(line.countedBy) ?? 'Someone') : null,
          };
        }),
      };
    });
    const locName = new Map(session.locations.map((l) => [l.id, l.name]));

    const lineByKey = new Map(lines.map((l) => [`${l.itemId}:${l.locationId}`, l]));
    const expectedKeys = new Set(expected.map((e) => `${e.itemId}:${e.locationId}`));

    const sheet: SheetLine[] = expected.map((e) => {
      const line = lineByKey.get(`${e.itemId}:${e.locationId}`);
      return {
        id: line?.id ?? null,
        itemId: e.itemId,
        itemCode: e.itemCode,
        itemName: e.itemName,
        baseUnit: e.baseUnit,
        locationId: e.locationId,
        locationName: e.locationName,
        ledgerQuantity: hidden(e.itemId, e.locationId) ? null : e.quantity,
        countedQuantity: line?.countedQuantity ?? null,
        expectedQuantity: hidden(e.itemId, e.locationId) ? 'Waiting' : (line?.expectedQuantity ?? null),
        variance: hidden(e.itemId, e.locationId) ? null : (line?.variance ?? null),
        movementId: line?.movementId ?? null,
      };
    });

    const extras: SheetLine[] = lines
      .filter((l) => !expectedKeys.has(`${l.itemId}:${l.locationId}`))
      .map((l) => ({
        id: l.id,
        itemId: l.itemId,
        itemCode: l.itemCode,
        itemName: l.itemName,
        baseUnit: l.baseUnit,
        locationId: l.locationId,
        locationName: locName.get(l.locationId) ?? l.locationName,
        ledgerQuantity: null,
        countedQuantity: l.countedQuantity,
        expectedQuantity: hidden(l.itemId, l.locationId) ? 'Waiting' : l.expectedQuantity,
        variance: hidden(l.itemId, l.locationId) ? null : l.variance,
        movementId: l.movementId,
      }));


    return {
      id: session.id,
      orgId: session.orgId,
      storeId: session.storeId,
      storeName: resolvedStoreName ?? session.storeId,
      status: session.status,
      countedOn: session.countedOn,
      note: session.note,
      committedAt: session.committedAt,
      journalEntryId: session.journalEntryId,
      openedByName: names.get(session.openedBy) ?? 'Someone',
      openedAt: session.openedAt,
      expiresAt: session.expiresAt,
      expired: session.expired,
      closedByName: session.closedBy ? (names.get(session.closedBy) ?? 'Someone') : null,
      closedAt: session.closedAt,
      locations: session.locations,
      sheet,
      extras,
      rooms,
    };
  });
}
