/**
 * v1_replay_runs + v1_replay_links - T-725 R0 (migration 0322). docs/tasks/725-replay-harness.md.
 * The only place SQL is written for the replay harness. Every function runs under the caller's org principal (`withOrgPrincipal`).
 *
 * A link is the harness's memory of ONE v1 record: `landed` (the v2 document it made) or `refused` (a plain reason). Nothing here decides which: the domain does,
 * and writes the link in the same transaction as the v2 document it describes.
 */
import { and, asc, desc, eq, gte, inArray, lte, sql } from 'drizzle-orm';
import type { Tx } from '../client';
import {
  v1ReplayLinks,
  v1ReplayRuns,
  type V1ReplayCounts,
  type V1ReplayLinkRow,
  type V1ReplayMode,
  type V1ReplayRunRow,
  type V1ReplayRunStatus,
} from '../../schema/v1-replay';
import { salesDays } from '../../schema/sales-days';
import type { Money } from '@shareat/core/money';
import { persons } from '../../schema/persons';

export type { V1ReplayCounts, V1ReplayLinkRow, V1ReplayRunRow, V1ReplayMode, V1ReplayRunStatus };

export interface InsertRunInput {
  readonly orgId: string;
  readonly startedBy: string;
  readonly kinds: readonly string[];
  readonly storeIds: readonly string[];
  readonly dateFrom: string;
  readonly dateTo: string;
  readonly mode: V1ReplayMode;
}

export async function insertRun(tx: Tx, input: InsertRunInput): Promise<{ id: string }> {
  const [row] = await tx
    .insert(v1ReplayRuns)
    .values({ ...input, kinds: [...input.kinds], storeIds: [...input.storeIds] })
    .returning({ id: v1ReplayRuns.id });
  return row!;
}

export async function finishRun(tx: Tx, orgId: string, runId: string, status: Exclude<V1ReplayRunStatus, 'running'>, counts: V1ReplayCounts): Promise<void> {
  await tx
    .update(v1ReplayRuns)
    .set({ status, counts, finishedAt: sql`now()` })
    .where(and(eq(v1ReplayRuns.orgId, orgId), eq(v1ReplayRuns.id, runId)));
}

export async function listRuns(tx: Tx, orgId: string, limit = 20): Promise<V1ReplayRunRow[]> {
  return tx.select().from(v1ReplayRuns).where(eq(v1ReplayRuns.orgId, orgId)).orderBy(desc(v1ReplayRuns.startedAt)).limit(limit);
}

export async function getLink(tx: Tx, orgId: string, kind: string, v1Path: string): Promise<V1ReplayLinkRow | undefined> {
  const [row] = await tx
    .select()
    .from(v1ReplayLinks)
    .where(and(eq(v1ReplayLinks.orgId, orgId), eq(v1ReplayLinks.kind, kind), eq(v1ReplayLinks.v1Path, v1Path)))
    .limit(1);
  return row;
}

export interface LinkFacts {
  readonly runId: string;
  readonly storeId: string | null;
  readonly businessDate: string | null;
  readonly v1Hash: string;
  readonly v1Amount: Money | null;
  readonly state: 'landed' | 'refused';
  readonly v2Table: string | null;
  readonly v2Id: string | null;
  readonly reason: string | null;
}

export async function insertLink(tx: Tx, orgId: string, kind: string, v1Path: string, facts: LinkFacts): Promise<{ id: string }> {
  const [row] = await tx.insert(v1ReplayLinks).values({ orgId, kind, v1Path, ...facts }).returning({ id: v1ReplayLinks.id });
  return row!;
}

/** A refused record judged again (landed this time, or refused for a new reason): the row is rewritten whole, in place. */
export async function rewriteLink(tx: Tx, orgId: string, linkId: string, facts: LinkFacts): Promise<void> {
  await tx
    .update(v1ReplayLinks)
    .set({ ...facts, createdAt: sql`now()` })
    .where(and(eq(v1ReplayLinks.orgId, orgId), eq(v1ReplayLinks.id, linkId)));
}

/** Flags a landed link `changed in v1` (reason set) or clears the flag (reason null): the v2 document and the stored hash are left alone. */
export async function setLinkReason(tx: Tx, orgId: string, linkId: string, reason: string | null): Promise<void> {
  await tx
    .update(v1ReplayLinks)
    .set({ reason })
    .where(and(eq(v1ReplayLinks.orgId, orgId), eq(v1ReplayLinks.id, linkId), eq(v1ReplayLinks.state, 'landed')));
}

export async function deleteLink(tx: Tx, orgId: string, linkId: string): Promise<void> {
  await tx.delete(v1ReplayLinks).where(and(eq(v1ReplayLinks.orgId, orgId), eq(v1ReplayLinks.id, linkId)));
}

export interface ListLinksInput {
  readonly kinds?: readonly string[];
  readonly storeIds?: readonly string[];
  readonly from?: string;
  readonly to?: string;
}

export async function listLinks(tx: Tx, orgId: string, input: ListLinksInput = {}): Promise<V1ReplayLinkRow[]> {
  const where = [eq(v1ReplayLinks.orgId, orgId)];
  if (input.kinds && input.kinds.length > 0) where.push(inArray(v1ReplayLinks.kind, [...input.kinds]));
  if (input.storeIds && input.storeIds.length > 0) where.push(inArray(v1ReplayLinks.storeId, [...input.storeIds]));
  if (input.from) where.push(gte(v1ReplayLinks.businessDate, input.from));
  if (input.to) where.push(lte(v1ReplayLinks.businessDate, input.to));
  return tx
    .select()
    .from(v1ReplayLinks)
    .where(and(...where))
    .orderBy(asc(v1ReplayLinks.businessDate), asc(v1ReplayLinks.v1Path));
}

/**
 * What the v2 side holds for the match: the live (not voided) sales days the replay made, per store and business date. A day someone edited after it landed
 * is counted at its CURRENT total, so an edit shows up as a difference.
 */
export async function salesDayTotalsOfLinks(
  tx: Tx,
  orgId: string,
  input: { readonly storeIds?: readonly string[]; readonly from: string; readonly to: string },
): Promise<{ storeId: string; businessDate: string; count: number; amount: string }[]> {
  const where = [
    eq(v1ReplayLinks.orgId, orgId),
    eq(v1ReplayLinks.kind, 'sales_day'),
    eq(v1ReplayLinks.state, 'landed'),
    sql`${salesDays.status} <> 'voided'`,
    gte(salesDays.businessDate, input.from),
    lte(salesDays.businessDate, input.to),
  ];
  if (input.storeIds && input.storeIds.length > 0) where.push(inArray(salesDays.storeId, [...input.storeIds]));
  const rows = await tx
    .select({
      storeId: salesDays.storeId,
      businessDate: salesDays.businessDate,
      count: sql<number>`count(*)::int`,
      amount: sql<string>`coalesce(sum(${salesDays.totalSales}), 0)::text`,
    })
    .from(v1ReplayLinks)
    .innerJoin(salesDays, and(eq(salesDays.id, v1ReplayLinks.v2Id), eq(salesDays.orgId, v1ReplayLinks.orgId)))
    .where(and(...where))
    .groupBy(salesDays.storeId, salesDays.businessDate)
    .orderBy(asc(salesDays.businessDate), asc(salesDays.storeId));
  return rows;
}

/**
 * The store's "Last day on v1" (T-724, migration 0321: `pos_v1_store_links.v1_last_day`), or null when none is set, the store has no live link, or the database does not have T-724 yet
 * (the column is then absent: no store has a last day, so nothing is cut off). The replay takes this as an injected lookup so a test never needs it.
 */
export async function v1LastDayOfStore(tx: Tx, orgId: string, storeId: string): Promise<string | null> {
  const col = (await tx.execute(sql`
    select 1 as present from information_schema.columns
    where table_schema = current_schema() and table_name = 'pos_v1_store_links' and column_name = 'v1_last_day'`)) as unknown as unknown[];
  if (col.length === 0) return null;
  const rows = (await tx.execute(sql`
    select v1_last_day::text as day from pos_v1_store_links
    where org_id = ${orgId} and store_id = ${storeId} and unlinked_at is null
    limit 1`)) as unknown as { day: string | null }[];
  return rows[0]?.day ?? null;
}

/** The org's replay principal by its display name (a `person`-kind row), or undefined before its first use. Oldest wins. */
export async function findPersonIdByName(tx: Tx, orgId: string, displayName: string): Promise<string | undefined> {
  const [row] = await tx
    .select({ id: persons.id })
    .from(persons)
    .where(and(eq(persons.orgId, orgId), eq(persons.displayName, displayName), eq(persons.kind, 'person')))
    .orderBy(asc(persons.createdAt), asc(persons.id))
    .limit(1);
  return row?.id;
}
