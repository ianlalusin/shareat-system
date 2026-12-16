/**
 * v1_drift - T-735 S1 (migration 0338). docs/tasks/735-v1-nightly-drift-check.md. The only place SQL is written for the nightly v1 drift findings.
 * Every function runs under the caller's org principal (`withOrgPrincipal`). Nothing here reads v1 or decides what counts as drift: the domain does.
 */
import { and, asc, eq, gte, inArray, isNotNull, isNull, lte, sql } from 'drizzle-orm';
import type { Tx } from '../client';
import { v1Drift, type V1DriftChange, type V1DriftRow } from '../../schema/v1-drift';
import { stores } from '../../schema/stores';

export type { V1DriftChange, V1DriftRow };

export interface OpenDriftWindow {
  readonly storeId: string;
  readonly kind: string;
  readonly from: string;
  readonly to: string;
}

/** The open findings of one store and kind whose business date is inside the window the check just covered. */
export async function listOpenInWindow(tx: Tx, orgId: string, w: OpenDriftWindow): Promise<V1DriftRow[]> {
  return tx
    .select()
    .from(v1Drift)
    .where(
      and(
        eq(v1Drift.orgId, orgId),
        eq(v1Drift.storeId, w.storeId),
        eq(v1Drift.kind, w.kind),
        isNull(v1Drift.clearedAt),
        gte(v1Drift.businessDate, w.from),
        lte(v1Drift.businessDate, w.to),
      ),
    );
}

/** An ORG-WIDE finding (a loyalty member, migration 0346) carries neither a store nor a business date: both null, together (the table's pair CHECK). */
export interface DriftFinding {
  readonly storeId: string | null;
  readonly kind: string;
  readonly v1Path: string;
  readonly businessDate: string | null;
  readonly change: V1DriftChange;
}

/** Records a finding seen tonight: a new open row, or (when one is already open for this record) its date, change and last-seen time are refreshed. Returns true when the row is new. */
export async function upsertOpen(tx: Tx, orgId: string, f: DriftFinding): Promise<boolean> {
  const inserted = await tx
    .insert(v1Drift)
    .values({ orgId, ...f })
    .onConflictDoUpdate({
      target: [v1Drift.orgId, v1Drift.kind, v1Drift.v1Path],
      // Two partial unique indexes (0346): the store-scoped one and the org-wide one; the predicate picks the one this row belongs to.
      targetWhere: and(isNull(v1Drift.clearedAt), f.storeId === null ? isNull(v1Drift.storeId) : isNotNull(v1Drift.storeId)),
      set: { businessDate: f.businessDate, change: f.change, lastSeenAt: sql`now()` },
    })
    .returning({ isNew: sql<boolean>`(xmax = 0)` });
  return inserted[0]?.isNew === true;
}

/** Clears a finding because a later check found v1 and the link agree again (or the link is gone). No person is named. */
export async function clearAuto(tx: Tx, orgId: string, id: string, reason: string): Promise<void> {
  await tx
    .update(v1Drift)
    .set({ clearedAt: sql`now()`, clearReason: reason })
    .where(and(eq(v1Drift.orgId, orgId), eq(v1Drift.id, id), isNull(v1Drift.clearedAt)));
}

/** A person dismisses an open DELETED finding with a reason. Returns the row, or undefined when it is not open or not a deleted one (the CHECK is the backstop). */
export async function dismissDeleted(tx: Tx, orgId: string, id: string, personId: string, reason: string): Promise<V1DriftRow | undefined> {
  const [row] = await tx
    .update(v1Drift)
    .set({ clearedAt: sql`now()`, clearedBy: personId, clearReason: reason })
    .where(and(eq(v1Drift.orgId, orgId), eq(v1Drift.id, id), eq(v1Drift.change, 'deleted'), isNull(v1Drift.clearedAt)))
    .returning();
  return row;
}

/** The open ORG-WIDE findings (no store, no date) of one kind: the window of an org kind is the whole kind. */
export async function listOpenOrgWide(tx: Tx, orgId: string, kind: string): Promise<V1DriftRow[]> {
  return tx.select().from(v1Drift).where(and(eq(v1Drift.orgId, orgId), eq(v1Drift.kind, kind), isNull(v1Drift.storeId), isNull(v1Drift.clearedAt)));
}

/** Paths of org-wide DELETED findings a person already dismissed: the check never reopens them. */
export async function dismissedDeletedPathsOrgWide(tx: Tx, orgId: string, kind: string): Promise<Set<string>> {
  const rows = await tx
    .select({ v1Path: v1Drift.v1Path })
    .from(v1Drift)
    .where(and(eq(v1Drift.orgId, orgId), eq(v1Drift.kind, kind), isNull(v1Drift.storeId), eq(v1Drift.change, 'deleted'), sql`${v1Drift.clearedBy} is not null`));
  return new Set(rows.map((r) => r.v1Path));
}

/** storeName is null for an org-wide finding. */
export type OpenDriftRow = V1DriftRow & { storeName: string | null };

/** Every open finding of the org (optionally of some stores), oldest business date first. */
export async function listOpen(tx: Tx, orgId: string, input: { readonly storeIds?: readonly string[] } = {}): Promise<OpenDriftRow[]> {
  // shortcut: with storeIds set, org-wide (store_id null) rows are dropped; they only show where storeIds is unset (the org-admin replay page). Upgrade if a per-store view must list them.
  const where = [eq(v1Drift.orgId, orgId), isNull(v1Drift.clearedAt)];
  if (input.storeIds && input.storeIds.length > 0) where.push(inArray(v1Drift.storeId, [...input.storeIds]));
  const rows = await tx
    .select({ drift: v1Drift, storeName: stores.name })
    .from(v1Drift)
    .leftJoin(stores, and(eq(stores.id, v1Drift.storeId), eq(stores.orgId, v1Drift.orgId)))
    .where(and(...where))
    .orderBy(asc(v1Drift.businessDate), asc(v1Drift.v1Path));
  return rows.map((r) => ({ ...r.drift, storeName: r.storeName }));
}

export async function countOpen(tx: Tx, orgId: string, input: { readonly storeIds?: readonly string[] } = {}): Promise<number> {
  // shortcut: with storeIds set, org-wide (store_id null) rows are dropped; they only show where storeIds is unset (the org-admin replay page). Upgrade if a per-store view must list them.
  const where = [eq(v1Drift.orgId, orgId), isNull(v1Drift.clearedAt)];
  if (input.storeIds && input.storeIds.length > 0) where.push(inArray(v1Drift.storeId, [...input.storeIds]));
  const [row] = await tx.select({ n: sql<number>`count(*)::int` }).from(v1Drift).where(and(...where));
  return row?.n ?? 0;
}

/** What the replay has already copied for one store: each kind it holds a link for, with that kind's OWN earliest business date. */
export async function replayedFootprint(tx: Tx, orgId: string, storeId: string): Promise<{ kinds: { kind: string; firstDate: string }[] }> {
  const rows = await tx.execute(sql`
    select kind, min(business_date)::text as first_date
    from v1_replay_links
    where org_id = ${orgId} and store_id = ${storeId} and business_date is not null
    group by kind
    order by kind`);
  return { kinds: (rows as unknown as { kind: string; first_date: string }[]).map((r) => ({ kind: r.kind, firstDate: r.first_date })) };
}

/** Paths of DELETED findings a person already dismissed in this window: the check never reopens them (a dismissal is a decision). */
export async function dismissedDeletedPaths(tx: Tx, orgId: string, w: OpenDriftWindow): Promise<Set<string>> {
  const rows = await tx
    .select({ v1Path: v1Drift.v1Path })
    .from(v1Drift)
    .where(
      and(
        eq(v1Drift.orgId, orgId),
        eq(v1Drift.storeId, w.storeId),
        eq(v1Drift.kind, w.kind),
        eq(v1Drift.change, 'deleted'),
        sql`${v1Drift.clearedBy} is not null`,
        gte(v1Drift.businessDate, w.from),
        lte(v1Drift.businessDate, w.to),
      ),
    );
  return new Set(rows.map((r) => r.v1Path));
}
