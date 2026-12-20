/**
 * T-752 (migration 0355) - `ai_knowledge`: private company documents (manuals) that Ask ERP may read, ADR-014 s4.4. The table T-641 deferred.
 *
 * One row is one document. Lifecycle draft -> approved -> retired. The BODY lives here (Postgres), never in git and never in file storage: it is small text and is searched in memory.
 *  - `audience` decides who Ask ERP may read it to: `everyone` (anyone who may use Ask ERP), `manager` (also holds view_financial_reports), `owner` (also holds manage_ai_hub).
 *    The filter is in the repo function `listApprovedKnowledge`, not in the prompt.
 *  - An APPROVED row's title, audience and body never change (trigger). A correction is a NEW draft whose `replaces_id` names the old row; approving it retires the old row in the same transaction.
 *
 * NOTE: ENABLE + FORCE ROW LEVEL SECURITY, the org-isolation policy, the CHECKs the builder cannot say, the same-org composite FKs, the immutability trigger and the column-level
 * UPDATE grant (no DELETE) are hand-added in migration 0355.
 */
import { sql } from 'drizzle-orm';
import { check, foreignKey, index, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { organizations } from './organizations';
import { persons } from './persons';

export const KNOWLEDGE_AUDIENCES = ['everyone', 'manager', 'owner'] as const;
export type KnowledgeAudienceName = (typeof KNOWLEDGE_AUDIENCES)[number];
export const KNOWLEDGE_STATUSES = ['draft', 'approved', 'retired'] as const;
export type KnowledgeStatusName = (typeof KNOWLEDGE_STATUSES)[number];

export const aiKnowledge = pgTable(
  'ai_knowledge',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    title: text('title').notNull(),
    audience: text('audience', { enum: KNOWLEDGE_AUDIENCES }).notNull(),
    /** The document text. ⛔ Never logged, never in an audit row, never in a URL or a flash. */
    body: text('body').notNull(),
    status: text('status', { enum: KNOWLEDGE_STATUSES }).notNull().default('draft'),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => persons.id, { onDelete: 'restrict' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    approvedBy: uuid('approved_by').references(() => persons.id, { onDelete: 'restrict' }),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    retiredBy: uuid('retired_by').references(() => persons.id, { onDelete: 'restrict' }),
    retiredAt: timestamp('retired_at', { withTimezone: true }),
    /** The document this draft replaces; approving this one retires that one. Same table, same organisation. */
    replacesId: uuid('replaces_id'),
  },
  (t) => [
    unique('ai_knowledge_org_id_unique').on(t.orgId, t.id),
    index('ai_knowledge_org_status_idx').on(t.orgId, t.status),
    check('ai_knowledge_title_check', sql`char_length(${t.title}) between 1 and 120`),
    check('ai_knowledge_body_check', sql`char_length(${t.body}) between 1 and 100000`),
    check('ai_knowledge_audience_check', sql`${t.audience} in ('everyone', 'manager', 'owner')`),
    check('ai_knowledge_status_check', sql`${t.status} in ('draft', 'approved', 'retired')`),
    check('ai_knowledge_approved_needs_approver_check', sql`${t.status} = 'draft' or (${t.approvedBy} is not null and ${t.approvedAt} is not null)`),
    check('ai_knowledge_retired_needs_retirer_check', sql`${t.status} <> 'retired' or (${t.retiredBy} is not null and ${t.retiredAt} is not null)`),
    check('ai_knowledge_draft_is_clean_check', sql`${t.status} <> 'draft' or (${t.approvedBy} is null and ${t.approvedAt} is null and ${t.retiredBy} is null and ${t.retiredAt} is null)`),
    foreignKey({ columns: [t.orgId, t.createdBy], foreignColumns: [persons.orgId, persons.id], name: 'ai_knowledge_created_by_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.approvedBy], foreignColumns: [persons.orgId, persons.id], name: 'ai_knowledge_approved_by_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.retiredBy], foreignColumns: [persons.orgId, persons.id], name: 'ai_knowledge_retired_by_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.replacesId], foreignColumns: [t.orgId, t.id], name: 'ai_knowledge_replaces_same_org_fk' }).onDelete('restrict'),
  ],
);

export type AiKnowledgeRow = typeof aiKnowledge.$inferSelect;
