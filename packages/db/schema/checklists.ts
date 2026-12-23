/**
 * T-779 / WO-15 (migration 0361) - shift checklists: templates, template items, daily reports, and
 * report items (copied from the template at submit so later template edits never alter a submitted
 * report).
 *
 * All four tables carry `org_id` + `store_id` (`org_column` RLS, ENABLE + FORCE RLS, standard org
 * isolation). Store-owned parent links use composite `(store_id, x)` FKs only (DB-RULES #3).
 * Templates and items are retired (`is_active = false`), never deleted. Accepted reports and their
 * items are immutable at the database level via `ENABLE ALWAYS` triggers (`checklist_reports_guard`
 * and `checklist_report_items_guard`), and no DELETE grant is given to `shareat_app`.
 */
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { positions } from './employment';
import { organizations } from './organizations';
import { persons } from './persons';
import { storedFiles } from './stored-files';
import { stores } from './stores';

export const CHECKLIST_SHIFTS = ['opening', 'mid', 'closing'] as const;
export type ChecklistShift = (typeof CHECKLIST_SHIFTS)[number];

export const CHECKLIST_REPORT_STATUSES = ['submitted', 'sent_back', 'accepted'] as const;
export type ChecklistReportStatus = (typeof CHECKLIST_REPORT_STATUSES)[number];

export const checklistTemplates = pgTable(
  'checklist_templates',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    storeId: uuid('store_id')
      .notNull()
      .references(() => stores.id, { onDelete: 'restrict' }),
    shift: text('shift', { enum: CHECKLIST_SHIFTS }).notNull(),
    /** Null means any store position may submit this checklist. */
    positionId: uuid('position_id').references(() => positions.id, { onDelete: 'restrict' }),
    name: text('name').notNull(),
    isActive: boolean('is_active').notNull().default(true),
    retiredAt: timestamp('retired_at', { withTimezone: true }),
    sortOrder: integer('sort_order').notNull().default(0),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => persons.id, { onDelete: 'restrict' }),
    updatedBy: uuid('updated_by')
      .notNull()
      .references(() => persons.id, { onDelete: 'restrict' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('checklist_templates_org_id_id_unique').on(t.orgId, t.id),
    unique('checklist_templates_store_id_id_unique').on(t.storeId, t.id),
    index('checklist_templates_store_active_idx').on(t.storeId, t.isActive, t.shift, t.sortOrder),
    check('checklist_templates_shift_check', sql`${t.shift} in ('opening','mid','closing')`),
    check('checklist_templates_name_check', sql`length(btrim(${t.name})) between 1 and 120`),
    check('checklist_templates_retired_at_check', sql`${t.isActive} = (${t.retiredAt} is null)`),
    check('checklist_templates_sort_order_check', sql`${t.sortOrder} >= 0`),
    foreignKey({ columns: [t.orgId, t.storeId], foreignColumns: [stores.orgId, stores.id], name: 'checklist_templates_store_id_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.positionId], foreignColumns: [positions.orgId, positions.id], name: 'checklist_templates_position_id_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.createdBy], foreignColumns: [persons.orgId, persons.id], name: 'checklist_templates_created_by_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.updatedBy], foreignColumns: [persons.orgId, persons.id], name: 'checklist_templates_updated_by_same_org_fk' }).onDelete('restrict'),
  ],
);

export const checklistTemplateItems = pgTable(
  'checklist_template_items',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    storeId: uuid('store_id')
      .notNull()
      .references(() => stores.id, { onDelete: 'restrict' }),
    /** Composite same-store FK (store_id, template_id) -> checklist_templates(store_id, id) only. */
    templateId: uuid('template_id').notNull(),
    text: text('text').notNull(),
    needsPhoto: boolean('needs_photo').notNull().default(false),
    sortOrder: integer('sort_order').notNull().default(0),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('checklist_template_items_store_id_id_unique').on(t.storeId, t.id),
    index('checklist_template_items_template_idx').on(t.templateId, t.isActive, t.sortOrder),
    check('checklist_template_items_text_check', sql`length(btrim(${t.text})) between 1 and 200`),
    check('checklist_template_items_sort_order_check', sql`${t.sortOrder} >= 0`),
    foreignKey({ columns: [t.orgId, t.storeId], foreignColumns: [stores.orgId, stores.id], name: 'checklist_template_items_store_id_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.storeId, t.templateId], foreignColumns: [checklistTemplates.storeId, checklistTemplates.id], name: 'checklist_template_items_template_same_store_fk' }).onDelete('restrict'),
  ],
);

export const checklistReports = pgTable(
  'checklist_reports',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    storeId: uuid('store_id')
      .notNull()
      .references(() => stores.id, { onDelete: 'restrict' }),
    /** Composite same-store FK (store_id, template_id) -> checklist_templates(store_id, id) only. */
    templateId: uuid('template_id').notNull(),
    /** Calendar day in Asia/Manila (not POS business day). */
    businessDate: date('business_date', { mode: 'string' }).notNull(),
    status: text('status', { enum: CHECKLIST_REPORT_STATUSES }).notNull().default('submitted'),
    submittedBy: uuid('submitted_by')
      .notNull()
      .references(() => persons.id, { onDelete: 'restrict' }),
    submittedAt: timestamp('submitted_at', { withTimezone: true }).notNull().defaultNow(),
    decidedBy: uuid('decided_by').references(() => persons.id, { onDelete: 'restrict' }),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    managerNote: text('manager_note'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('checklist_reports_store_id_id_unique').on(t.storeId, t.id),
    unique('checklist_reports_template_date_unique').on(t.templateId, t.businessDate),
    index('checklist_reports_store_date_status_idx').on(t.storeId, t.businessDate, t.status),
    check('checklist_reports_status_check', sql`${t.status} in ('submitted','sent_back','accepted')`),
    check('checklist_reports_manager_note_check', sql`${t.managerNote} is null or length(btrim(${t.managerNote})) between 1 and 500`),
    check('checklist_reports_decision_pair_check', sql`(${t.decidedBy} is null) = (${t.decidedAt} is null)`),
    check(
      'checklist_reports_status_shape_check',
      sql`${t.status} = 'submitted' or (${t.status} = 'sent_back' and ${t.decidedBy} is not null and ${t.decidedAt} is not null and ${t.managerNote} is not null and length(btrim(${t.managerNote})) >= 1) or (${t.status} = 'accepted' and ${t.decidedBy} is not null and ${t.decidedAt} is not null and ${t.decidedBy} <> ${t.submittedBy})`,
    ),
    foreignKey({ columns: [t.orgId, t.storeId], foreignColumns: [stores.orgId, stores.id], name: 'checklist_reports_store_id_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.storeId, t.templateId], foreignColumns: [checklistTemplates.storeId, checklistTemplates.id], name: 'checklist_reports_template_same_store_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.submittedBy], foreignColumns: [persons.orgId, persons.id], name: 'checklist_reports_submitted_by_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.decidedBy], foreignColumns: [persons.orgId, persons.id], name: 'checklist_reports_decided_by_same_org_fk' }).onDelete('restrict'),
  ],
);

export const checklistReportItems = pgTable(
  'checklist_report_items',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    storeId: uuid('store_id')
      .notNull()
      .references(() => stores.id, { onDelete: 'restrict' }),
    /** Composite same-store FK (store_id, report_id) -> checklist_reports(store_id, id) only. */
    reportId: uuid('report_id').notNull(),
    /** Provenance link only; text and needs_photo are copied at submit and frozen by trigger. */
    templateItemId: uuid('template_item_id'),
    text: text('text').notNull(),
    needsPhoto: boolean('needs_photo').notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
    done: boolean('done').notNull(),
    fileId: uuid('file_id').references(() => storedFiles.id, { onDelete: 'restrict' }),
    sentBack: boolean('sent_back').notNull().default(false),
    answeredBy: uuid('answered_by')
      .notNull()
      .references(() => persons.id, { onDelete: 'restrict' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('checklist_report_items_report_order_idx').on(t.reportId, t.done, t.sortOrder),
    index('checklist_report_items_file_idx')
      .on(t.fileId)
      .where(sql`${t.fileId} is not null`),
    check('checklist_report_items_text_check', sql`length(btrim(${t.text})) between 1 and 200`),
    check('checklist_report_items_sort_order_check', sql`${t.sortOrder} >= 0`),
    check('checklist_report_items_photo_required_check', sql`not ${t.done} or not ${t.needsPhoto} or ${t.fileId} is not null`),
    foreignKey({ columns: [t.orgId, t.storeId], foreignColumns: [stores.orgId, stores.id], name: 'checklist_report_items_store_id_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.storeId, t.reportId], foreignColumns: [checklistReports.storeId, checklistReports.id], name: 'checklist_report_items_report_same_store_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.storeId, t.templateItemId], foreignColumns: [checklistTemplateItems.storeId, checklistTemplateItems.id], name: 'checklist_report_items_template_item_same_store_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.fileId], foreignColumns: [storedFiles.orgId, storedFiles.id], name: 'checklist_report_items_file_id_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.answeredBy], foreignColumns: [persons.orgId, persons.id], name: 'checklist_report_items_answered_by_same_org_fk' }).onDelete('restrict'),
  ],
);

export type ChecklistTemplateRow = typeof checklistTemplates.$inferSelect;
export type ChecklistTemplateItemRow = typeof checklistTemplateItems.$inferSelect;
export type ChecklistReportRow = typeof checklistReports.$inferSelect;
export type ChecklistReportItemRow = typeof checklistReportItems.$inferSelect;
