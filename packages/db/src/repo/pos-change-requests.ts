/**
 * T-681 S3+S4 - the SQL of a server's change request (migration 0312): insert, lock, list, decide. No rule lives here (packages/domain/src/pos/change-requests.ts owns them).
 */
import { and, asc, eq, sql } from 'drizzle-orm';
import { menuItemVariants, menuItems } from '../../schema/menu';
import { persons } from '../../schema/persons';
import { posChangeRequests, type PosChangeRequestRow } from '../../schema/pos-change-requests';
import { posStands, tableSessions } from '../../schema/pos-v2';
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
