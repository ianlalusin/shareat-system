/**
 * Private documents for Ask ERP. T-752 (migration 0355, ADR-014 s4.4).
 *
 * SQL only, every read and write filtered by `org_id` (RLS backstops it). The domain (`packages/domain/src/ai/knowledge.ts`) owns every rule, sentence, capability and audit row. Nothing here authorizes.
 *
 * ⛔ THE AUDIENCE AND STATUS FILTER LIVES HERE, in `listApprovedKnowledge`, not in a prompt: it returns `status = 'approved'` rows whose audience is in the list the CALLER computed from the
 * asker's own capabilities. A draft or a retired row is never returned by it. ⛔ A list for the screen (`listKnowledgeMeta`) never selects `body`; one reader does (`getKnowledge`), for one row.
 */
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import type { Tx } from '../client';
import { aiKnowledge, type AiKnowledgeRow, type KnowledgeAudienceName, type KnowledgeStatusName } from '../../schema/ai-knowledge';

export interface KnowledgeMetaRow {
  id: string;
  title: string;
  audience: KnowledgeAudienceName;
  status: KnowledgeStatusName;
  chars: number;
  createdByName: string;
  createdAt: Date;
  approvedByName: string | null;
  approvedAt: Date | null;
  retiredAt: Date | null;
  replacesId: string | null;
}

/** Every document of the org for the screen, WITHOUT the body: facts only, newest first. */
export async function listKnowledgeMeta(tx: Tx, orgId: string): Promise<KnowledgeMetaRow[]> {
  const rows = await tx.execute<{
    id: string;
    title: string;
    audience: KnowledgeAudienceName;
    status: KnowledgeStatusName;
    chars: number;
    created_by_name: string;
    created_at: Date;
    approved_by_name: string | null;
    approved_at: Date | null;
    retired_at: Date | null;
    replaces_id: string | null;
  }>(sql`
    select k.id, k.title, k.audience, k.status, char_length(k.body)::int as chars, c.display_name as created_by_name, k.created_at,
           a.display_name as approved_by_name, k.approved_at, k.retired_at, k.replaces_id
      from ai_knowledge k
      join persons c on c.id = k.created_by
      left join persons a on a.id = k.approved_by
     where k.org_id = ${orgId}
     order by k.created_at desc, k.id desc`);
  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    audience: r.audience,
    status: r.status,
    chars: r.chars,
    createdByName: r.created_by_name,
    createdAt: new Date(r.created_at),
    approvedByName: r.approved_by_name,
    approvedAt: r.approved_at ? new Date(r.approved_at) : null,
    retiredAt: r.retired_at ? new Date(r.retired_at) : null,
    replacesId: r.replaces_id,
  }));
}

/** One document WITH its body (the screen opens one row at a time). */
export async function getKnowledge(tx: Tx, orgId: string, id: string): Promise<AiKnowledgeRow | null> {
  const [row] = await tx.select().from(aiKnowledge).where(and(eq(aiKnowledge.orgId, orgId), eq(aiKnowledge.id, id)));
  return row ?? null;
}

export async function insertDraft(
  tx: Tx,
  input: { orgId: string; title: string; audience: KnowledgeAudienceName; body: string; createdBy: string; replacesId: string | null },
): Promise<{ id: string }> {
  const [row] = await tx.insert(aiKnowledge).values({ ...input, status: 'draft' }).returning({ id: aiKnowledge.id });
  return row!;
}

/** Rewrites a DRAFT. Returns false when the row is not a draft of this org any more (the trigger would refuse anyway). */
export async function updateDraft(tx: Tx, orgId: string, id: string, v: { title: string; audience: KnowledgeAudienceName; body: string }): Promise<boolean> {
  const rows = await tx
    .update(aiKnowledge)
    .set({ title: v.title, audience: v.audience, body: v.body })
    .where(and(eq(aiKnowledge.orgId, orgId), eq(aiKnowledge.id, id), eq(aiKnowledge.status, 'draft')))
    .returning({ id: aiKnowledge.id });
  return rows.length === 1;
}

/** draft -> approved. False when it was not a draft. */
export async function markApproved(tx: Tx, orgId: string, id: string, approvedBy: string): Promise<boolean> {
  const rows = await tx
    .update(aiKnowledge)
    .set({ status: 'approved', approvedBy, approvedAt: sql`now()` })
    .where(and(eq(aiKnowledge.orgId, orgId), eq(aiKnowledge.id, id), eq(aiKnowledge.status, 'draft')))
    .returning({ id: aiKnowledge.id });
  return rows.length === 1;
}

/** approved -> retired. False when it was not approved. */
export async function markRetired(tx: Tx, orgId: string, id: string, retiredBy: string): Promise<boolean> {
  const rows = await tx
    .update(aiKnowledge)
    .set({ status: 'retired', retiredBy, retiredAt: sql`now()` })
    .where(and(eq(aiKnowledge.orgId, orgId), eq(aiKnowledge.id, id), eq(aiKnowledge.status, 'approved')))
    .returning({ id: aiKnowledge.id });
  return rows.length === 1;
}

/**
 * The documents Ask ERP may read to ONE asker: approved ones only, and only those whose audience is in `audiences` (a list the CALLER worked out from the asker's own capabilities, on this question).
 * An empty list returns nothing. ⛔ This is the data-layer lock; there is no other filter after it.
 */
export async function listApprovedKnowledge(
  tx: Tx,
  orgId: string,
  audiences: readonly KnowledgeAudienceName[],
): Promise<{ id: string; title: string; audience: KnowledgeAudienceName; body: string }[]> {
  if (audiences.length === 0) return [];
  return tx
    .select({ id: aiKnowledge.id, title: aiKnowledge.title, audience: aiKnowledge.audience, body: aiKnowledge.body })
    .from(aiKnowledge)
    .where(and(eq(aiKnowledge.orgId, orgId), eq(aiKnowledge.status, 'approved'), inArray(aiKnowledge.audience, [...audiences])))
    .orderBy(asc(aiKnowledge.createdAt), desc(aiKnowledge.id));
}

