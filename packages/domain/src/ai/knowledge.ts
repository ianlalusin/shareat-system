/**
 * The AI hub's Knowledge section: private company documents (manuals) that Ask ERP may read. T-752 (migration 0355, ADR-014 s4.4).
 *
 * Every function is gated by `authorizeHub` (`manage_ai_hub`, super admin only, plus an admin role) as its FIRST statement, BEFORE any field check.
 * Lifecycle: save a DRAFT, APPROVE it (the person who wrote it may: there is one owner), RETIRE it. An approved document is never edited: Replace makes a new draft that names the old one, and
 * approving that draft retires the old one in the same transaction.
 *
 * ⛔ THE BODY: it is read back only for the one row the screen opens (`listKnowledge`'s `open`), and it is in no audit row, no message, no error and no log. An audit row carries the id, the title,
 * the audience and the character count, and nothing else about the text.
 */
import type { Actor } from '@shareat/auth';
import { aiKnowledgeRepo, auditLogRepo, type Tx } from '@shareat/db';
import { KNOWLEDGE_RETIRE_RULES, KNOWLEDGE_RULES } from '../field-rules/ai-knowledge';
import { assertFieldRules } from '../shared/field-rules-assert';
import { gone, refuse } from '../shared/refusal';
import { authorizeHub } from './shared';

export const KNOWLEDGE_AUDIENCE_LIST = ['everyone', 'manager', 'owner'] as const;
export type KnowledgeAudienceChoice = (typeof KNOWLEDGE_AUDIENCE_LIST)[number];

/** What each audience means, in the screen's words. */
export const KNOWLEDGE_AUDIENCE_LABEL: Record<KnowledgeAudienceChoice, string> = {
  everyone: 'Everyone who may use Ask ERP',
  manager: 'Managers (who may read the financial reports)',
  owner: 'Owner only (who may use the AI hub)',
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function audienceOf(raw: string): KnowledgeAudienceChoice {
  const a = KNOWLEDGE_AUDIENCE_LIST.find((x) => x === raw);
  if (!a) throw refuse(`ai knowledge: audience ${raw.slice(0, 12)}`, 'Choose who may be answered from this document: everyone, managers or the owner only.');
  return a;
}
function idOf(raw: string): string {
  if (!UUID.test(raw)) throw gone('ai knowledge: not an id', 'document');
  return raw;
}

export interface KnowledgeDocView {
  id: string;
  title: string;
  audience: KnowledgeAudienceChoice;
  status: 'draft' | 'approved' | 'retired';
  chars: number;
  createdByName: string;
  createdAt: Date;
  approvedByName: string | null;
  approvedAt: Date | null;
  retiredAt: Date | null;
  replacesId: string | null;
}
export interface KnowledgeView {
  documents: KnowledgeDocView[];
  /** The one document the screen opened, WITH its text (to edit a draft, or to start a replacement from an approved one). */
  open: { id: string; title: string; audience: KnowledgeAudienceChoice; status: 'draft' | 'approved' | 'retired'; body: string } | null;
}

/** The facts of every document (never a body), plus the text of the one opened. */
export async function listKnowledge(tx: Tx, actor: Actor, input: { openId?: string | null } = {}): Promise<KnowledgeView> {
  await authorizeHub(tx, actor);
  const documents = await aiKnowledgeRepo.listKnowledgeMeta(tx, actor.orgId);
  let open: KnowledgeView['open'] = null;
  if (input.openId && UUID.test(input.openId)) {
    const row = await aiKnowledgeRepo.getKnowledge(tx, actor.orgId, input.openId);
    if (row && row.status !== 'retired') open = { id: row.id, title: row.title, audience: row.audience, status: row.status, body: row.body };
  }
  return { documents, open };
}

/**
 * Saves a document as a DRAFT. With `id`: rewrites that draft (all or nothing). With `replacesId`: a new draft that will replace that APPROVED document when it is approved. Otherwise a new draft.
 */
export async function saveKnowledgeDraft(
  tx: Tx,
  actor: Actor,
  input: { id?: string | null; replacesId?: string | null; title: string; audience: string; body: string },
): Promise<{ id: string }> {
  await authorizeHub(tx, actor);
  const audience = audienceOf(input.audience);
  const v = assertFieldRules(KNOWLEDGE_RULES, { title: input.title, body: input.body });
  const title = v.title ?? '';
  const body = v.body ?? '';
  const facts = { title, audience, chars: body.length };

  if (input.id) {
    const id = idOf(input.id);
    const row = await aiKnowledgeRepo.getKnowledge(tx, actor.orgId, id);
    if (!row) throw gone(`ai knowledge: ${id} not in org`, 'document');
    if (row.status !== 'draft') throw refuse(`ai knowledge: ${id} is ${row.status}, not a draft`, 'Only a draft can be edited. To change an approved document, press Replace.');
    if (!(await aiKnowledgeRepo.updateDraft(tx, actor.orgId, id, { title, audience, body }))) {
      throw refuse(`ai knowledge: ${id} stopped being a draft`, 'This document is no longer a draft. Reload the page.');
    }
    await auditLogRepo.append(tx, actor.orgId, {
      actorPersonId: actor.personId,
      action: 'ai_knowledge.saved',
      storeId: null,
      entityId: id,
      before: { title: row.title, audience: row.audience, chars: row.body.length },
      after: { ...facts, status: 'draft' },
      source: 'web',
    });
    return { id };
  }

  let replacesId: string | null = null;
  if (input.replacesId) {
    replacesId = idOf(input.replacesId);
    const old = await aiKnowledgeRepo.getKnowledge(tx, actor.orgId, replacesId);
    if (!old) throw gone(`ai knowledge: ${replacesId} not in org`, 'document');
    if (old.status !== 'approved') throw refuse(`ai knowledge: ${replacesId} is ${old.status}, cannot be replaced`, 'Only an approved document can be replaced.');
  }
  const saved = await aiKnowledgeRepo.insertDraft(tx, { orgId: actor.orgId, title, audience, body, createdBy: actor.personId, replacesId });
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'ai_knowledge.saved',
    storeId: null,
    entityId: saved.id,
    before: null,
    after: { ...facts, status: 'draft', replaces: replacesId },
    source: 'web',
  });
  return { id: saved.id };
}

/** draft -> approved. If the draft replaces an approved document, that one is retired in the SAME transaction (and audited as retired). */
export async function approveKnowledge(tx: Tx, actor: Actor, input: { id: string }): Promise<{ retiredId: string | null }> {
  await authorizeHub(tx, actor);
  const id = idOf(input.id);
  const row = await aiKnowledgeRepo.getKnowledge(tx, actor.orgId, id);
  if (!row) throw gone(`ai knowledge: ${id} not in org`, 'document');
  if (row.status !== 'draft') throw refuse(`ai knowledge: ${id} is ${row.status}, not a draft`, 'Only a draft can be approved. Reload the page.');
  if (!(await aiKnowledgeRepo.markApproved(tx, actor.orgId, id, actor.personId))) throw refuse(`ai knowledge: ${id} stopped being a draft`, 'This document is no longer a draft. Reload the page.');

  let retiredId: string | null = null;
  if (row.replacesId) {
    // an old document someone retired meanwhile is simply already gone: the new one is approved all the same
    if (await aiKnowledgeRepo.markRetired(tx, actor.orgId, row.replacesId, actor.personId)) retiredId = row.replacesId;
  }
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'ai_knowledge.approved',
    storeId: null,
    entityId: id,
    before: { status: 'draft' },
    after: { status: 'approved', title: row.title, audience: row.audience, chars: row.body.length, retires: retiredId },
    source: 'web',
  });
  if (retiredId) {
    const old = await aiKnowledgeRepo.getKnowledge(tx, actor.orgId, retiredId);
    await auditLogRepo.append(tx, actor.orgId, {
      actorPersonId: actor.personId,
      action: 'ai_knowledge.retired',
      storeId: null,
      entityId: retiredId,
      before: { status: 'approved' },
      after: { status: 'retired', title: old?.title ?? null, audience: old?.audience ?? null, chars: old ? old.body.length : null, replacedBy: id },
      source: 'web',
    });
  }
  return { retiredId };
}

/** approved -> retired, with a reason. A retired document is never read to anyone again. */
export async function retireKnowledge(tx: Tx, actor: Actor, input: { id: string; reason: string }): Promise<void> {
  await authorizeHub(tx, actor);
  const id = idOf(input.id);
  const reason = assertFieldRules(KNOWLEDGE_RETIRE_RULES, { reason: input.reason }).reason ?? '';
  const row = await aiKnowledgeRepo.getKnowledge(tx, actor.orgId, id);
  if (!row) throw gone(`ai knowledge: ${id} not in org`, 'document');
  if (row.status !== 'approved') throw refuse(`ai knowledge: ${id} is ${row.status}, not approved`, 'Only an approved document can be retired.');
  if (!(await aiKnowledgeRepo.markRetired(tx, actor.orgId, id, actor.personId))) throw refuse(`ai knowledge: ${id} stopped being approved`, 'This document is no longer approved. Reload the page.');
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'ai_knowledge.retired',
    storeId: null,
    entityId: id,
    before: { status: 'approved' },
    after: { status: 'retired', title: row.title, audience: row.audience, chars: row.body.length, reason },
    source: 'web',
  });
}
