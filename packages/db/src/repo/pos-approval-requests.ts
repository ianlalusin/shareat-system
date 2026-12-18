/**
 * T-742 (migration 0352) - the only place SQL is written for `pos_approval_requests`, the remote approval of a post-sale refund or deposit refund / keep. No rule lives here
 * (packages/domain/src/pos/approval-requests.ts owns them). Runs as `shareat_app`: SELECT, INSERT, UPDATE of status, decided_by, decided_at, decline_reason, used_at. Every function filters by org as well as by RLS.
 */
import { and, asc, eq, exists, gt, sql } from 'drizzle-orm';
import { posApprovalRequests, type ApprovalKind, type ApprovalSummary, type PosApprovalRequestRow } from '../../schema/pos-approval-requests';
import { posDayCloses } from '../../schema/pos-v2';
import type { Tx } from '../client';

export type { ApprovalKind, ApprovalSummary, PosApprovalRequestRow };

export interface NewApprovalRequest {
  orgId: string;
  storeId: string;
  kind: ApprovalKind;
  requestId: string;
  subjectId: string;
  payloadHash: string;
  summary: ApprovalSummary;
  requestedBy: string;
}

/** Undefined = a request for this (kind, request id) already exists (a racing twin): the caller reads it. */
export async function insertRequest(tx: Tx, r: NewApprovalRequest): Promise<PosApprovalRequestRow | undefined> {
  const [row] = await tx.insert(posApprovalRequests).values(r).onConflictDoNothing().returning();
  return row;
}

/** The request of a document by its own idempotency id; `forUpdate` locks the row (the request row lock comes BEFORE the store's Z lock everywhere). */
export async function getByRequestId(tx: Tx, orgId: string, kind: ApprovalKind, requestId: string, o: { forUpdate?: boolean } = {}): Promise<PosApprovalRequestRow | undefined> {
  const q = tx.select().from(posApprovalRequests).where(and(eq(posApprovalRequests.orgId, orgId), eq(posApprovalRequests.kind, kind), eq(posApprovalRequests.requestId, requestId)));
  const [row] = await (o.forUpdate ? q.for('update') : q);
  return row;
}

export async function getById(tx: Tx, orgId: string, id: string, o: { forUpdate?: boolean } = {}): Promise<PosApprovalRequestRow | undefined> {
  const q = tx.select().from(posApprovalRequests).where(and(eq(posApprovalRequests.orgId, orgId), eq(posApprovalRequests.id, id)));
  const [row] = await (o.forUpdate ? q.for('update') : q);
  return row;
}

/** True when the store closed a day (a Z) after `since`: a request older than that is from a closed day. */
export async function zSince(tx: Tx, orgId: string, storeId: string, since: Date): Promise<boolean> {
  const rows = await tx
    .select({ one: sql<number>`1` })
    .from(posDayCloses)
    .where(and(eq(posDayCloses.orgId, orgId), eq(posDayCloses.storeId, storeId), gt(posDayCloses.closedAt, since)))
    .limit(1);
  return rows.length > 0;
}

/** The store's pending requests with no Z since they were asked, oldest first. */
export async function listPendingOfStore(tx: Tx, orgId: string, storeId: string): Promise<PosApprovalRequestRow[]> {
  return tx
    .select()
    .from(posApprovalRequests)
    .where(
      and(
        eq(posApprovalRequests.orgId, orgId),
        eq(posApprovalRequests.storeId, storeId),
        eq(posApprovalRequests.status, 'pending'),
        sql`not ${exists(
          tx.select({ one: sql`1` }).from(posDayCloses).where(and(eq(posDayCloses.orgId, posApprovalRequests.orgId), eq(posDayCloses.storeId, posApprovalRequests.storeId), gt(posDayCloses.closedAt, posApprovalRequests.requestedAt))),
        )}`,
      ),
    )
    .orderBy(asc(posApprovalRequests.requestedAt));
}

/** pending -> approved | declined. The caller holds the row lock; false = it was no longer pending. */
export async function decide(tx: Tx, orgId: string, id: string, d: { status: 'approved' | 'declined'; decidedBy: string; declineReason: string | null }): Promise<boolean> {
  const rows = await tx
    .update(posApprovalRequests)
    .set({ status: d.status, decidedBy: d.decidedBy, decidedAt: sql`now()`, declineReason: d.declineReason })
    .where(and(eq(posApprovalRequests.orgId, orgId), eq(posApprovalRequests.id, id), eq(posApprovalRequests.status, 'pending')))
    .returning({ id: posApprovalRequests.id });
  return rows.length === 1;
}

/** approved -> used, once. The caller holds the row lock; false = it was no longer approved. */
export async function markUsed(tx: Tx, orgId: string, id: string): Promise<boolean> {
  const rows = await tx
    .update(posApprovalRequests)
    .set({ status: 'used', usedAt: sql`now()` })
    .where(and(eq(posApprovalRequests.orgId, orgId), eq(posApprovalRequests.id, id), eq(posApprovalRequests.status, 'approved')))
    .returning({ id: posApprovalRequests.id });
  return rows.length === 1;
}
