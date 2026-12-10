/**
 * T-681 S3+S4 - the SQL of a server's change request (migration 0312): insert, lock, list, decide. No rule lives here (packages/domain/src/pos/change-requests.ts owns them).
 */
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { menuItemVariants, menuItems } from '../../schema/menu';
import { persons } from '../../schema/persons';
import { posChangeRequests, type PosChangeRequestRow } from '../../schema/pos-change-requests';
import { posStands, tableSessionLines, tableSessions } from '../../schema/pos-v2';
import type { Tx } from '../client';

export type { PosChangeRequestRow };

export interface NewChangeRequest {
  orgId: string;
  storeId: string;
  sessionId: string;
  kind: 'heads' | 'package';
  requestedHeads: number | null;
  requestedVariantId: string | null;
  reasonKey: PosChangeRequestRow['reasonKey'];
  reasonNote: string | null;
  requestedBy: string;
  /** The billed heads at the moment of the request (audit M3). */
  headsAtRequest: number;
}

export async function insertRequest(tx: Tx, r: NewChangeRequest): Promise<PosChangeRequestRow> {
  const [row] = await tx.insert(posChangeRequests).values(r).returning();
  return row!;
}

/** One request of the store, locked (a racing approve and reject wait, then read the settled status). */
export async function getRequestForUpdate(tx: Tx, orgId: string, storeId: string, requestId: string): Promise<PosChangeRequestRow | undefined> {
  const [row] = await tx
    .select()
    .from(posChangeRequests)
    .where(and(eq(posChangeRequests.id, requestId), eq(posChangeRequests.orgId, orgId), eq(posChangeRequests.storeId, storeId)))
    .for('update');
  return row;
}

export async function getRequest(tx: Tx, orgId: string, storeId: string, requestId: string): Promise<PosChangeRequestRow | undefined> {
  const [row] = await tx
    .select()
    .from(posChangeRequests)
    .where(and(eq(posChangeRequests.id, requestId), eq(posChangeRequests.orgId, orgId), eq(posChangeRequests.storeId, storeId)));
  return row;
}

/** Pending -> approved / rejected. Returns false when the row was no longer pending (the caller holds the row lock, so this is a guard, not a race). */
export async function decideRequest(tx: Tx, orgId: string, storeId: string, requestId: string, status: 'approved' | 'rejected', by: string): Promise<boolean> {
  const rows = await tx
    .update(posChangeRequests)
    .set({ status, decidedBy: by, decidedAt: sql`now()` })
    .where(and(eq(posChangeRequests.id, requestId), eq(posChangeRequests.orgId, orgId), eq(posChangeRequests.storeId, storeId), eq(posChangeRequests.status, 'pending')))
    .returning({ id: posChangeRequests.id });
  return rows.length === 1;
}

/** The pending requests of a store for the cashier's list and the servers' badges: the table (stand), who asked, and for a package request the package's name. Oldest first. */
export async function listPendingOfStore(tx: Tx, orgId: string, storeId: string) {
  return tx
    .select({
      id: posChangeRequests.id,
      sessionId: posChangeRequests.sessionId,
      kind: posChangeRequests.kind,
      requestedHeads: posChangeRequests.requestedHeads,
      requestedVariantId: posChangeRequests.requestedVariantId,
      requestedPackageName: sql<string | null>`case when ${menuItemVariants.id} is null then null else ${menuItems.name} || coalesce(' - ' || ${menuItemVariants.label}, '') end`,
      reasonKey: posChangeRequests.reasonKey,
      reasonNote: posChangeRequests.reasonNote,
      requestedBy: posChangeRequests.requestedBy,
      requestedByName: persons.displayName,
      requestedAt: posChangeRequests.requestedAt,
      standNumber: posStands.number,
      standName: posStands.name,
      headsCashier: tableSessions.headsCashier,
      headsServer: tableSessions.headsServer,
    })
    .from(posChangeRequests)
    .innerJoin(tableSessions, and(eq(tableSessions.id, posChangeRequests.sessionId), eq(tableSessions.storeId, posChangeRequests.storeId)))
    .leftJoin(posStands, and(eq(posStands.id, tableSessions.standId), eq(posStands.storeId, tableSessions.storeId)))
    .innerJoin(persons, eq(persons.id, posChangeRequests.requestedBy))
    .leftJoin(menuItemVariants, eq(menuItemVariants.id, posChangeRequests.requestedVariantId))
    .leftJoin(menuItems, eq(menuItems.id, menuItemVariants.menuItemId))
    .where(and(eq(posChangeRequests.orgId, orgId), eq(posChangeRequests.storeId, storeId), eq(posChangeRequests.status, 'pending'), eq(tableSessions.status, 'open')))
    .orderBy(asc(posChangeRequests.requestedAt), asc(posChangeRequests.id));
}

/** Pending requests of tables that were paid or voided meanwhile: they can no longer be approved, so a reject (or the next sweep) closes them. Listed for the audit of a void. */
export async function listPendingOfSession(tx: Tx, orgId: string, storeId: string, sessionId: string): Promise<PosChangeRequestRow[]> {
  return tx
    .select()
    .from(posChangeRequests)
    .where(and(eq(posChangeRequests.orgId, orgId), eq(posChangeRequests.storeId, storeId), eq(posChangeRequests.sessionId, sessionId), eq(posChangeRequests.status, 'pending')));
}

/** L6: the table was paid or voided, so its waiting requests can no longer be decided: close them in the same transaction (decided_by = whoever paid or voided). Returns the ids closed. */
export async function closePendingOfSession(tx: Tx, orgId: string, storeId: string, sessionId: string, by: string): Promise<string[]> {
  const rows = await tx
    .update(posChangeRequests)
    .set({ status: 'closed', decidedBy: by, decidedAt: sql`now()` })
    .where(and(eq(posChangeRequests.orgId, orgId), eq(posChangeRequests.storeId, storeId), eq(posChangeRequests.sessionId, sessionId), eq(posChangeRequests.status, 'pending')))
    .returning({ id: posChangeRequests.id });
  return rows.map((r) => r.id);
}

/** The server's badges: which kind is pending on which open table. No names, no values. */
export async function listPendingKindsOfStore(tx: Tx, orgId: string, storeId: string): Promise<{ sessionId: string; kind: 'heads' | 'package' }[]> {
  return tx
    .select({ sessionId: posChangeRequests.sessionId, kind: posChangeRequests.kind })
    .from(posChangeRequests)
    .innerJoin(tableSessions, and(eq(tableSessions.id, posChangeRequests.sessionId), eq(tableSessions.storeId, posChangeRequests.storeId)))
    .where(and(eq(posChangeRequests.orgId, orgId), eq(posChangeRequests.storeId, storeId), eq(posChangeRequests.status, 'pending'), eq(tableSessions.status, 'open')))
    .orderBy(asc(posChangeRequests.requestedAt), asc(posChangeRequests.id));
}

/** The package each of these tables is on now (one query for the whole list, not one per request): the first live package line by time added. */
export async function currentPackageNames(tx: Tx, orgId: string, storeId: string, sessionIds: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (sessionIds.length === 0) return out;
  const rows = await tx
    .select({ sessionId: tableSessionLines.sessionId, name: tableSessionLines.name })
    .from(tableSessionLines)
    .where(and(eq(tableSessionLines.orgId, orgId), eq(tableSessionLines.storeId, storeId), inArray(tableSessionLines.sessionId, sessionIds), eq(tableSessionLines.kind, 'package'), sql`${tableSessionLines.cancelledQty} < ${tableSessionLines.qty}`))
    .orderBy(asc(tableSessionLines.addedAtDevice), asc(tableSessionLines.addedAt), asc(tableSessionLines.id));
  for (const r of rows) if (!out.has(r.sessionId)) out.set(r.sessionId, r.name);
  return out;
}

/** T-692: how many requests wait across SEVERAL stores, in one query: the same set `listPendingOfStore` lists (pending, on a table still open), counted. */
export async function countPendingOfStores(tx: Tx, orgId: string, storeIds: readonly string[]): Promise<number> {
  if (storeIds.length === 0) return 0;
  const rows = (await tx.execute(sql`
    select count(*)::int as n
    from pos_change_requests r
    join table_sessions s on s.id = r.session_id and s.store_id = r.store_id
    where r.org_id = ${orgId} and r.status = 'pending' and s.status = 'open'
      and r.store_id in (${sql.join(storeIds.map((id) => sql`${id}`), sql`, `)})
  `)) as unknown as Array<{ n: number }>;
  return Number(rows[0]?.n ?? 0);
}
