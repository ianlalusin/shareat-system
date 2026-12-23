/**
 * The only place SQL is written for shift checklists. T-779 / WO-15 (migration 0361).
 *
 * Templates and items are retired (`is_active = false`), never deleted. Report items are ordered
 * with not-done items FIRST (`done ASC, sort_order ASC, id ASC`) so a reviewing manager sees
 * missed duties at the top.
 */
import { and, asc, eq, inArray, notInArray } from 'drizzle-orm';
import {
  checklistReportItems,
  checklistReports,
  checklistTemplateItems,
  checklistTemplates,
  type ChecklistReportItemRow,
  type ChecklistReportRow,
  type ChecklistReportStatus,
  type ChecklistShift,
  type ChecklistTemplateItemRow,
  type ChecklistTemplateRow,
} from '../../schema/checklists';
import { storedFiles } from '../../schema/stored-files';
import type { Tx } from '../client';
import { recordGone } from './record-gone';

export async function getTemplateById(
  tx: Tx,
  orgId: string,
  id: string,
): Promise<ChecklistTemplateRow | undefined> {
  const [row] = await tx
    .select()
    .from(checklistTemplates)
    .where(and(eq(checklistTemplates.orgId, orgId), eq(checklistTemplates.id, id)))
    .limit(1);
  return row;
}

export async function listTemplatesForStore(
  tx: Tx,
  orgId: string,
  storeId: string,
  opts: { activeOnly?: boolean } = {},
): Promise<ChecklistTemplateRow[]> {
  const conds = [eq(checklistTemplates.orgId, orgId), eq(checklistTemplates.storeId, storeId)];
  if (opts.activeOnly) conds.push(eq(checklistTemplates.isActive, true));
  return tx
    .select()
    .from(checklistTemplates)
    .where(and(...conds))
    .orderBy(asc(checklistTemplates.shift), asc(checklistTemplates.sortOrder), asc(checklistTemplates.name), asc(checklistTemplates.id));
}

export async function insertTemplate(
  tx: Tx,
  input: {
    orgId: string;
    storeId: string;
    shift: ChecklistShift;
    positionId: string | null;
    name: string;
    isActive: boolean;
    retiredAt: Date | null;
    sortOrder: number;
    createdBy: string;
    updatedBy: string;
    createdAt?: Date;
    updatedAt?: Date;
  },
): Promise<ChecklistTemplateRow> {
  const [row] = await tx.insert(checklistTemplates).values(input).returning();
  return row!;
}

export async function updateTemplate(
  tx: Tx,
  orgId: string,
  id: string,
  patch: {
    shift: ChecklistShift;
    positionId: string | null;
    name: string;
    isActive: boolean;
    retiredAt: Date | null;
    sortOrder: number;
    updatedBy: string;
    updatedAt: Date;
  },
): Promise<ChecklistTemplateRow> {
  const [row] = await tx
    .update(checklistTemplates)
    .set(patch)
    .where(and(eq(checklistTemplates.orgId, orgId), eq(checklistTemplates.id, id)))
    .returning();
  if (!row) throw recordGone(`updateTemplate: template ${id} not found in org ${orgId}`, 'checklist template');
  return row;
}

export async function listTemplateItems(
  tx: Tx,
  orgId: string,
  templateId: string,
  opts: { activeOnly?: boolean } = {},
): Promise<ChecklistTemplateItemRow[]> {
  const conds = [eq(checklistTemplateItems.orgId, orgId), eq(checklistTemplateItems.templateId, templateId)];
  if (opts.activeOnly) conds.push(eq(checklistTemplateItems.isActive, true));
  return tx
    .select()
    .from(checklistTemplateItems)
    .where(and(...conds))
    .orderBy(asc(checklistTemplateItems.sortOrder), asc(checklistTemplateItems.id));
}

export async function listTemplateItemsForTemplates(
  tx: Tx,
  orgId: string,
  templateIds: readonly string[],
  opts: { activeOnly?: boolean } = {},
): Promise<ChecklistTemplateItemRow[]> {
  if (templateIds.length === 0) return [];
  const conds = [
    eq(checklistTemplateItems.orgId, orgId),
    inArray(checklistTemplateItems.templateId, [...templateIds]),
  ];
  if (opts.activeOnly) conds.push(eq(checklistTemplateItems.isActive, true));
  return tx
    .select()
    .from(checklistTemplateItems)
    .where(and(...conds))
    .orderBy(asc(checklistTemplateItems.sortOrder), asc(checklistTemplateItems.id));
}

export async function insertTemplateItem(
  tx: Tx,
  input: {
    orgId: string;
    storeId: string;
    templateId: string;
    text: string;
    needsPhoto: boolean;
    sortOrder: number;
    isActive: boolean;
  },
): Promise<ChecklistTemplateItemRow> {
  const [row] = await tx.insert(checklistTemplateItems).values(input).returning();
  return row!;
}

export async function updateTemplateItem(
  tx: Tx,
  orgId: string,
  id: string,
  patch: {
    sortOrder?: number;
    isActive?: boolean;
    updatedAt: Date;
  },
): Promise<ChecklistTemplateItemRow> {
  const [row] = await tx
    .update(checklistTemplateItems)
    .set(patch)
    .where(and(eq(checklistTemplateItems.orgId, orgId), eq(checklistTemplateItems.id, id)))
    .returning();
  if (!row) throw recordGone(`updateTemplateItem: item ${id} not found in org ${orgId}`, 'checklist template item');
  return row;
}

export async function getReportById(
  tx: Tx,
  orgId: string,
  id: string,
  opts: { forUpdate?: boolean } = {},
): Promise<ChecklistReportRow | undefined> {
  const q = tx
    .select()
    .from(checklistReports)
    .where(and(eq(checklistReports.orgId, orgId), eq(checklistReports.id, id)))
    .limit(1);
  const [row] = opts.forUpdate ? await q.for('update') : await q;
  return row;
}

export async function getReportByTemplateAndDate(
  tx: Tx,
  orgId: string,
  templateId: string,
  businessDate: string,
): Promise<ChecklistReportRow | undefined> {
  const [row] = await tx
    .select()
    .from(checklistReports)
    .where(
      and(
        eq(checklistReports.orgId, orgId),
        eq(checklistReports.templateId, templateId),
        eq(checklistReports.businessDate, businessDate),
      ),
    )
    .limit(1);
  return row;
}

export async function listReportsForStoreDate(
  tx: Tx,
  orgId: string,
  storeId: string,
  businessDate: string,
): Promise<ChecklistReportRow[]> {
  return tx
    .select()
    .from(checklistReports)
    .where(
      and(
        eq(checklistReports.orgId, orgId),
        eq(checklistReports.storeId, storeId),
        eq(checklistReports.businessDate, businessDate),
      ),
    )
    .orderBy(asc(checklistReports.submittedAt), asc(checklistReports.id));
}

export async function insertReport(
  tx: Tx,
  input: {
    id: string;
    orgId: string;
    storeId: string;
    templateId: string;
    businessDate: string;
    submittedBy: string;
    submittedAt: Date;
  },
): Promise<ChecklistReportRow> {
  const [row] = await tx
    .insert(checklistReports)
    .values({
      ...input,
      status: 'submitted',
    })
    .returning();
  return row!;
}

export async function updateReport(
  tx: Tx,
  orgId: string,
  id: string,
  patch: {
    status: ChecklistReportStatus;
    submittedAt?: Date;
    decidedBy?: string | null;
    decidedAt?: Date | null;
    managerNote?: string | null;
    updatedAt: Date;
  },
): Promise<ChecklistReportRow> {
  const [row] = await tx
    .update(checklistReports)
    .set(patch)
    .where(and(eq(checklistReports.orgId, orgId), eq(checklistReports.id, id)))
    .returning();
  if (!row) throw recordGone(`updateReport: report ${id} not found in org ${orgId}`, 'checklist report');
  return row;
}

/** Ordered with NOT-DONE items first (`done ASC, sort_order ASC, id ASC`) so managers see missed duties first. */
export async function listReportItems(
  tx: Tx,
  orgId: string,
  reportId: string,
): Promise<ChecklistReportItemRow[]> {
  return tx
    .select()
    .from(checklistReportItems)
    .where(and(eq(checklistReportItems.orgId, orgId), eq(checklistReportItems.reportId, reportId)))
    .orderBy(asc(checklistReportItems.done), asc(checklistReportItems.sortOrder), asc(checklistReportItems.id));
}

export async function listReportItemsForReports(
  tx: Tx,
  orgId: string,
  reportIds: readonly string[],
): Promise<ChecklistReportItemRow[]> {
  if (reportIds.length === 0) return [];
  return tx
    .select()
    .from(checklistReportItems)
    .where(and(eq(checklistReportItems.orgId, orgId), inArray(checklistReportItems.reportId, [...reportIds])))
    .orderBy(asc(checklistReportItems.done), asc(checklistReportItems.sortOrder), asc(checklistReportItems.id));
}

export async function insertReportItems(
  tx: Tx,
  rows: readonly {
    orgId: string;
    storeId: string;
    reportId: string;
    templateItemId: string;
    text: string;
    needsPhoto: boolean;
    sortOrder: number;
    done: boolean;
    fileId: string | null;
    sentBack: boolean;
    answeredBy: string;
  }[],
): Promise<ChecklistReportItemRow[]> {
  if (rows.length === 0) return [];
  return tx.insert(checklistReportItems).values([...rows]).returning();
}

export async function updateReportItem(
  tx: Tx,
  orgId: string,
  id: string,
  patch: {
    done?: boolean;
    fileId?: string | null;
    sentBack?: boolean;
    answeredBy?: string;
    updatedAt: Date;
  },
): Promise<ChecklistReportItemRow> {
  const [row] = await tx
    .update(checklistReportItems)
    .set(patch)
    .where(and(eq(checklistReportItems.orgId, orgId), eq(checklistReportItems.id, id)))
    .returning();
  if (!row) throw recordGone(`updateReportItem: item ${id} not found in org ${orgId}`, 'checklist report item');
  return row;
}

/**
 * Replaced `checklist_photo` files still linked to `reportItemIds` that are no longer referenced
 * by any item's active `file_id`. Kept until acceptance, then released in `acceptChecklist`.
 */
export async function listSupersededChecklistFiles(
  tx: Tx,
  orgId: string,
  reportItemIds: readonly string[],
  activeFileIds: readonly string[],
): Promise<string[]> {
  if (reportItemIds.length === 0) return [];
  const conds = [
    eq(storedFiles.orgId, orgId),
    eq(storedFiles.purpose, 'checklist_photo'),
    inArray(storedFiles.linkedTo, [...reportItemIds]),
  ];
  if (activeFileIds.length > 0) {
    conds.push(notInArray(storedFiles.id, [...activeFileIds]));
  }
  const rows = await tx.select({ id: storedFiles.id }).from(storedFiles).where(and(...conds));
  return rows.map((r) => r.id);
}
