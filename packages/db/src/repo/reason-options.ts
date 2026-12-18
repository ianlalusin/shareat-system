/**
 * T-741 S3 (migration 0349) - the only place SQL is written for `reason_options`, the company reason lists of the POS. The domain (`packages/domain/src/pos/reason-options.ts`) decides every rule.
 * Runs as `shareat_app`: SELECT, INSERT and UPDATE of label, sort_order, active, updated_by, updated_at. No function deletes: a reason is switched off. Every function filters by org as well as by RLS.
 */
import { and, asc, eq, sql } from 'drizzle-orm';
import type { Tx } from '../client';
import { reasonOptions, type ReasonKind, type ReasonOptionRow } from '../../schema/reason-options';

export type { ReasonKind, ReasonOptionRow };

/** Every row of the company, by list, then order, then label (the screen shows inactive ones too). */
export async function listAll(tx: Tx, orgId: string): Promise<ReasonOptionRow[]> {
  return tx
    .select()
    .from(reasonOptions)
    .where(eq(reasonOptions.orgId, orgId))
    .orderBy(asc(reasonOptions.kind), asc(reasonOptions.sortOrder), asc(reasonOptions.label), asc(reasonOptions.id));
}

/** The active rows of the company, ordered by sort_order and then label. What the POS snapshot carries. */
export async function listActive(tx: Tx, orgId: string): Promise<ReasonOptionRow[]> {
  return tx
    .select()
    .from(reasonOptions)
    .where(and(eq(reasonOptions.orgId, orgId), eq(reasonOptions.active, true)))
    .orderBy(asc(reasonOptions.sortOrder), asc(reasonOptions.label), asc(reasonOptions.id));
}

/** One row of the company; `lock` takes it FOR UPDATE (an edit decides on the current row). */
export async function getById(tx: Tx, orgId: string, id: string, lock = false): Promise<ReasonOptionRow | undefined> {
  const q = tx.select().from(reasonOptions).where(and(eq(reasonOptions.orgId, orgId), eq(reasonOptions.id, id)));
  const [row] = lock ? await q.for('update') : await q;
  return row;
}

/** One ACTIVE row of one list, or undefined (an inactive row, another list's row, a ghost id). */
export async function getActiveOfKind(tx: Tx, orgId: string, kind: ReasonKind, id: string): Promise<ReasonOptionRow | undefined> {
  const [row] = await tx
    .select()
    .from(reasonOptions)
    .where(and(eq(reasonOptions.orgId, orgId), eq(reasonOptions.kind, kind), eq(reasonOptions.id, id), eq(reasonOptions.active, true)));
  return row;
}

/** Locks every row of one list FOR UPDATE, so two admins switching off the last two reasons at once take turns (the keep-one count then sees the first one's commit). */
export async function lockKind(tx: Tx, orgId: string, kind: ReasonKind): Promise<void> {
  await tx.select({ id: reasonOptions.id }).from(reasonOptions).where(and(eq(reasonOptions.orgId, orgId), eq(reasonOptions.kind, kind))).for('update');
}

/** How many ACTIVE rows the list has. */
export async function countActiveOfKind(tx: Tx, orgId: string, kind: ReasonKind): Promise<number> {
  const [row] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(reasonOptions)
    .where(and(eq(reasonOptions.orgId, orgId), eq(reasonOptions.kind, kind), eq(reasonOptions.active, true)));
  return row?.n ?? 0;
}

/** The row of this list with the same label (ignoring case and outer spaces), other than `exceptId`, or undefined. */
export async function findSameLabel(tx: Tx, orgId: string, kind: ReasonKind, label: string, exceptId?: string): Promise<ReasonOptionRow | undefined> {
  const rows = await tx
    .select()
    .from(reasonOptions)
    .where(and(eq(reasonOptions.orgId, orgId), eq(reasonOptions.kind, kind), sql`lower(btrim(${reasonOptions.label})) = lower(btrim(${label}))`));
  return rows.find((r) => r.id !== exceptId);
}

export async function insert(tx: Tx, input: { orgId: string; kind: ReasonKind; label: string; sortOrder: number; by: string }): Promise<ReasonOptionRow> {
  const [row] = await tx
    .insert(reasonOptions)
    .values({ orgId: input.orgId, kind: input.kind, label: input.label, sortOrder: input.sortOrder, createdBy: input.by, updatedBy: input.by })
    .returning();
  return row!;
}

export async function update(tx: Tx, orgId: string, id: string, set: { label: string; sortOrder: number; active: boolean; by: string }): Promise<ReasonOptionRow> {
  const [row] = await tx
    .update(reasonOptions)
    .set({ label: set.label, sortOrder: set.sortOrder, active: set.active, updatedBy: set.by, updatedAt: sql`now()` })
    .where(and(eq(reasonOptions.orgId, orgId), eq(reasonOptions.id, id)))
    .returning();
  return row!;
}
