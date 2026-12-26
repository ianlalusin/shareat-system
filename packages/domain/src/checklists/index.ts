/**
 * Shift checklists domain rules (T-779 / WO-15, migration 0361).
 *
 * Every function calls `authorize()` FIRST and audits every write.
 * - Templates and items are retired (`is_active = false`, `retired_at`), never deleted.
 * - Changing a template item's wording or `needs_photo` retires the old item and creates a new one,
 *   so a stale form referencing the old item id is refused rather than recorded against new words.
 * - A template is due on a Manila calendar day from the day it was created up to, not including, the
 *   day it was retired (`retired_at`). Reports already sent for it stay visible.
 * - A template bound to a position may be submitted/resubmitted only by someone holding that
 *   position at that store, or by a reviewer (`review_checklist`). Staff see their own and "anyone"
 *   lists as due; reviewers see all.
 * - Submitted items ALWAYS come from the template on the server (text & needs_photo copied at submit),
 *   and every item records `answered_by` (updated on resubmit when a second person finishes a
 *   sent-back report). Accepting a report you submitted OR answered any item on is refused (domain
 *   + DB CHECK/trigger).
 * - An item may be submitted as `done = false`. A photo (`checklist_photo`) is required only when
 *   `done = true` AND `needs_photo = true`. A replaced photo is kept linked during review and
 *   released only when the report is accepted.
 * - Replaying submit (same `reportId`, even after midnight), send-back, resubmit, or accept by the
 *   same person returns the first result idempotently.
 */
import { authorize, can, type Actor } from '@shareat/auth';
import { parseBusinessDate, toBusinessDate } from '@shareat/core/datetime';
import {
  advisoryLocksRepo,
  auditLogRepo,
  checklistsRepo,
  employmentRepo,
  filesRepo,
  UUID_SHAPE,
  type ChecklistReportItemRow,
  type ChecklistReportRow,
  type ChecklistShift,
  type ChecklistTemplateItemRow,
  type ChecklistTemplateRow,
  type Tx,
} from '@shareat/db';
import { isUniqueViolation } from '@shareat/db/pg-error';
import { ruleValue } from '../business-rules/rules';
import { claimUpload } from '../files';
import { capAuditText } from '../shared/audit-text';
import { refuse } from '../shared/refusal';
import { checkChecklistDateWindow } from './date-window';

export { checkChecklistDateWindow, manilaHourOf, type ChecklistDateWindowVerdict } from './date-window';

/** Test-only clock argument (never part of public input DTOs). */
export interface ChecklistClock {
  readonly now?: Date;
}

const VALID_SHIFTS: ReadonlySet<string> = new Set(['opening', 'mid', 'closing']);

function sameStringSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const v of a) if (!b.has(v)) return false;
  return true;
}

/** The one rule for whether a list is due on a day; the due list and submit both use it. */
function isDueOn(template: ChecklistTemplateRow, businessDate: string): boolean {
  if (businessDate < toBusinessDate(template.createdAt)) return false;
  return template.retiredAt === null || businessDate < toBusinessDate(template.retiredAt);
}

async function heldPositionIdsAtStore(tx: Tx, personId: string, storeId: string): Promise<Set<string>> {
  const emp = await employmentRepo.findOpenEmployment(tx, personId, storeId);
  if (!emp) return new Set();
  const rows = await employmentRepo.listEmploymentPositions(tx, emp.id);
  return new Set(rows.map((r) => r.positionId));
}

async function assertMaySubmitForPosition(
  tx: Tx,
  actor: Actor,
  storeId: string,
  positionId: string | null,
): Promise<void> {
  if (positionId === null) return;
  if (await can(tx, actor, 'review_checklist', { storeId })) return;
  const held = await heldPositionIdsAtStore(tx, actor.personId, storeId);
  if (!held.has(positionId)) {
    throw refuse(
      `checklist: actor ${actor.personId} does not hold position ${positionId} at store ${storeId}`,
      'This checklist is assigned to a different position at this store.',
    );
  }
}

export interface SaveChecklistTemplateItemInput {
  readonly id?: string;
  readonly text: string;
  readonly needsPhoto?: boolean;
  readonly sortOrder?: number;
  readonly isActive?: boolean;
}

export interface SaveChecklistTemplateInput {
  readonly id?: string;
  readonly storeId: string;
  readonly shift: ChecklistShift;
  readonly positionId?: string | null;
  readonly name: string;
  readonly isActive?: boolean;
  readonly sortOrder?: number;
  readonly items: readonly SaveChecklistTemplateItemInput[];
}

export interface SavedChecklistTemplate {
  readonly id: string;
  readonly template: ChecklistTemplateRow;
  readonly items: readonly ChecklistTemplateItemRow[];
}

export async function saveChecklistTemplate(
  tx: Tx,
  actor: Actor,
  input: SaveChecklistTemplateInput,
  clock?: ChecklistClock,
): Promise<SavedChecklistTemplate> {
  await authorize(tx, actor, 'manage_checklists', { storeId: input.storeId });

  if (!VALID_SHIFTS.has(input.shift)) {
    throw refuse(`saveChecklistTemplate: invalid shift ${JSON.stringify(input.shift)}`, 'Choose opening, mid, or closing shift.');
  }
  const name = input.name.trim();
  if (name.length < 1 || name.length > 120) {
    throw refuse('saveChecklistTemplate: invalid name length', 'Template name must be between 1 and 120 characters.');
  }
  const sortOrder = input.sortOrder ?? 0;
  if (!Number.isInteger(sortOrder) || sortOrder < 0) {
    throw refuse('saveChecklistTemplate: negative sortOrder', 'Order must be a whole number zero or greater.');
  }
  const isActive = input.isActive ?? true;
  const positionId = input.positionId ?? null;
  if (positionId !== null) {
    if (!UUID_SHAPE.test(positionId)) {
      throw refuse('saveChecklistTemplate: invalid positionId', 'Choose a valid position.');
    }
    const storePositions = await employmentRepo.listPositions(tx, actor.orgId, input.storeId);
    const pos = storePositions.find((p) => p.id === positionId);
    if (!pos) {
      throw refuse(`saveChecklistTemplate: position ${positionId} not available at store ${input.storeId}`, 'That position is not available at this store.');
    }
  }

  const parsedItems = input.items.map((item, idx) => {
    const text = item.text.trim();
    if (text.length < 1 || text.length > 200) {
      throw refuse(`saveChecklistTemplate: item ${idx} text length invalid`, 'Each checklist item must be between 1 and 200 characters.');
    }
    const itemSort = item.sortOrder ?? idx;
    if (!Number.isInteger(itemSort) || itemSort < 0) {
      throw refuse(`saveChecklistTemplate: item ${idx} sortOrder invalid`, 'Item order must be a whole number zero or greater.');
    }
    if (item.id !== undefined && !UUID_SHAPE.test(item.id)) {
      throw refuse(`saveChecklistTemplate: invalid item id ${item.id}`, 'Unknown checklist item.');
    }
    return {
      id: item.id,
      text,
      needsPhoto: Boolean(item.needsPhoto),
      sortOrder: itemSort,
      isActive: item.isActive ?? true,
    };
  });

  if (isActive && !parsedItems.some((i) => i.isActive)) {
    throw refuse('saveChecklistTemplate: active template has no active items', 'An active checklist template needs at least one active item.');
  }

  const now = clock?.now ?? new Date();
  let template: ChecklistTemplateRow;
  let beforeState: Record<string, unknown> | null = null;

  if (input.id) {
    if (!UUID_SHAPE.test(input.id)) {
      throw refuse(`saveChecklistTemplate: invalid template id ${input.id}`, 'That checklist template could not be found.');
    }
    const existing = await checklistsRepo.getTemplateById(tx, actor.orgId, input.id);
    if (!existing || existing.storeId !== input.storeId) {
      throw refuse(`saveChecklistTemplate: template ${input.id} not in store ${input.storeId}`, 'That checklist template could not be found at this store.');
    }
    beforeState = {
      shift: existing.shift,
      positionId: existing.positionId,
      name: existing.name,
      isActive: existing.isActive,
      retiredAt: existing.retiredAt,
      sortOrder: existing.sortOrder,
    };
    const retiredAt = isActive ? null : (existing.retiredAt ?? now);
    template = await checklistsRepo.updateTemplate(tx, actor.orgId, existing.id, {
      shift: input.shift,
      positionId,
      name,
      isActive,
      retiredAt,
      sortOrder,
      updatedBy: actor.personId,
      updatedAt: now,
    });

    const existingItems = await checklistsRepo.listTemplateItems(tx, actor.orgId, existing.id);
    const existingById = new Map(existingItems.map((i) => [i.id, i]));
    const seenIds = new Set<string>();

    for (const item of parsedItems) {
      if (item.id) {
        const old = existingById.get(item.id);
        if (!old) {
          throw refuse(`saveChecklistTemplate: unknown item ${item.id} on template ${existing.id}`, 'One of the checklist items does not belong to this template.');
        }
        if (seenIds.has(item.id)) {
          throw refuse(`saveChecklistTemplate: duplicate item ${item.id}`, 'Duplicate checklist item in request.');
        }
        seenIds.add(item.id);

        // Changing wording or photo requirement retires the old item and creates a new row so a
        // stale form carrying the old item id is refused rather than recorded against new words.
        const meaningChanged = old.text !== item.text || old.needsPhoto !== item.needsPhoto;
        if (meaningChanged) {
          if (old.isActive) {
            await checklistsRepo.updateTemplateItem(tx, actor.orgId, old.id, {
              isActive: false,
              updatedAt: now,
            });
          }
          if (item.isActive) {
            await checklistsRepo.insertTemplateItem(tx, {
              orgId: actor.orgId,
              storeId: input.storeId,
              templateId: existing.id,
              text: item.text,
              needsPhoto: item.needsPhoto,
              sortOrder: item.sortOrder,
              isActive: true,
            });
          }
        } else {
          await checklistsRepo.updateTemplateItem(tx, actor.orgId, old.id, {
            sortOrder: item.sortOrder,
            isActive: item.isActive,
            updatedAt: now,
          });
        }
      } else {
        await checklistsRepo.insertTemplateItem(tx, {
          orgId: actor.orgId,
          storeId: input.storeId,
          templateId: existing.id,
          text: item.text,
          needsPhoto: item.needsPhoto,
          sortOrder: item.sortOrder,
          isActive: item.isActive,
        });
      }
    }

    // Retire omitted active items — never delete.
    for (const old of existingItems) {
      if (old.isActive && !seenIds.has(old.id)) {
        await checklistsRepo.updateTemplateItem(tx, actor.orgId, old.id, {
          isActive: false,
          updatedAt: now,
        });
      }
    }
  } else {
    if (parsedItems.some((i) => i.id !== undefined)) {
      throw refuse('saveChecklistTemplate: new template cannot reference existing item ids', 'Unknown checklist item.');
    }
    template = await checklistsRepo.insertTemplate(tx, {
      orgId: actor.orgId,
      storeId: input.storeId,
      shift: input.shift,
      positionId,
      name,
      isActive,
      retiredAt: isActive ? null : now,
      sortOrder,
      createdBy: actor.personId,
      updatedBy: actor.personId,
      createdAt: now,
      updatedAt: now,
    });
    for (const item of parsedItems) {
      await checklistsRepo.insertTemplateItem(tx, {
        orgId: actor.orgId,
        storeId: input.storeId,
        templateId: template.id,
        text: item.text,
        needsPhoto: item.needsPhoto,
        sortOrder: item.sortOrder,
        isActive: item.isActive,
      });
    }
  }

  const items = await checklistsRepo.listTemplateItems(tx, actor.orgId, template.id);
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'checklist.template_saved',
    storeId: input.storeId,
    entityId: template.id,
    before: beforeState,
    after: {
      shift: template.shift,
      positionId: template.positionId,
      name: capAuditText(template.name),
      isActive: template.isActive,
      activeItemCount: items.filter((i) => i.isActive).length,
    },
    source: 'web',
  });

  return { id: template.id, template, items };
}

export interface ChecklistReportWithItems {
  readonly report: ChecklistReportRow;
  /** Ordered not-done first (`done ASC, sortOrder ASC, id ASC`) so a manager sees missed duties first. */
  readonly items: readonly ChecklistReportItemRow[];
}

export interface DueChecklistEntry {
  readonly template: ChecklistTemplateRow;
  readonly templateItems: readonly ChecklistTemplateItemRow[];
  readonly report: ChecklistReportWithItems | null;
  readonly isMissing: boolean;
}

export interface DueChecklistsResult {
  readonly businessDate: string;
  readonly due: readonly DueChecklistEntry[];
  readonly missing: readonly DueChecklistEntry[];
  readonly submitted: readonly ChecklistReportWithItems[];
  readonly sentBack: readonly ChecklistReportWithItems[];
  readonly accepted: readonly ChecklistReportWithItems[];
}

export interface ListDueChecklistsInput {
  readonly storeId: string;
  readonly businessDate?: string;
}

export async function listDueChecklists(
  tx: Tx,
  actor: Actor,
  input: ListDueChecklistsInput,
  clock?: ChecklistClock,
): Promise<DueChecklistsResult> {
  const scope = { storeId: input.storeId };
  const isReviewer =
    (await can(tx, actor, 'review_checklist', scope)) ||
    (await can(tx, actor, 'manage_checklists', scope));
  if (!isReviewer) {
    await authorize(tx, actor, 'submit_checklist', scope);
  }

  const now = clock?.now ?? new Date();
  let businessDate: string;
  try {
    businessDate = input.businessDate ? parseBusinessDate(input.businessDate) : toBusinessDate(now);
  } catch {
    throw refuse(`listDueChecklists: invalid businessDate ${JSON.stringify(input.businessDate)}`, 'Choose a valid checklist date (YYYY-MM-DD).');
  }

  const allTemplates = await checklistsRepo.listTemplatesForStore(tx, actor.orgId, input.storeId);
  const heldPositions = isReviewer ? null : await heldPositionIdsAtStore(tx, actor.personId, input.storeId);

  // Staff see their own position's and "anyone" lists; reviewers see all.
  const holds = (t: ChecklistTemplateRow) => heldPositions === null || t.positionId === null || heldPositions.has(t.positionId);
  const templates = allTemplates.filter((t) => isDueOn(t, businessDate) && holds(t));

  const heldTemplateIds = new Set(allTemplates.filter(holds).map((t) => t.id));
  const templateItems = await checklistsRepo.listTemplateItemsForTemplates(
    tx,
    actor.orgId,
    templates.map((t) => t.id),
    { activeOnly: true },
  );
  const allReportsRaw = await checklistsRepo.listReportsForStoreDate(tx, actor.orgId, input.storeId, businessDate);
  const reports = allReportsRaw.filter((r) => heldTemplateIds.has(r.templateId) || r.submittedBy === actor.personId);
  const reportItems = await checklistsRepo.listReportItemsForReports(
    tx,
    actor.orgId,
    reports.map((r) => r.id),
  );

  const tplItemsByTpl = new Map<string, ChecklistTemplateItemRow[]>();
  for (const ti of templateItems) {
    const list = tplItemsByTpl.get(ti.templateId) ?? [];
    list.push(ti);
    tplItemsByTpl.set(ti.templateId, list);
  }

  const repItemsByRep = new Map<string, ChecklistReportItemRow[]>();
  for (const ri of reportItems) {
    const list = repItemsByRep.get(ri.reportId) ?? [];
    list.push(ri);
    repItemsByRep.set(ri.reportId, list);
  }

  const reportByTpl = new Map<string, ChecklistReportWithItems>();
  const allReports: ChecklistReportWithItems[] = reports.map((report) => {
    const entry: ChecklistReportWithItems = { report, items: repItemsByRep.get(report.id) ?? [] };
    reportByTpl.set(report.templateId, entry);
    return entry;
  });

  const due: DueChecklistEntry[] = templates.map((template) => {
    const report = reportByTpl.get(template.id) ?? null;
    return {
      template,
      templateItems: tplItemsByTpl.get(template.id) ?? [],
      report,
      isMissing: report === null,
    };
  });

  return {
    businessDate,
    due,
    missing: due.filter((d) => d.isMissing),
    submitted: allReports.filter((r) => r.report.status === 'submitted'),
    sentBack: allReports.filter((r) => r.report.status === 'sent_back'),
    accepted: allReports.filter((r) => r.report.status === 'accepted'),
  };
}

export interface SubmitChecklistItemInput {
  readonly templateItemId: string;
  readonly done: boolean;
  readonly fileId?: string | null;
}

export interface SubmitChecklistInput {
  /** Caller-minted UUID for idempotency on double-submit. */
  readonly reportId: string;
  readonly storeId: string;
  readonly templateId: string;
  /** Manila calendar date (defaults to today in Manila). */
  readonly businessDate?: string;
  readonly items: readonly SubmitChecklistItemInput[];
}

export async function submitChecklist(
  tx: Tx,
  actor: Actor,
  input: SubmitChecklistInput,
  clock?: ChecklistClock,
): Promise<ChecklistReportWithItems> {
  await authorize(tx, actor, 'submit_checklist', { storeId: input.storeId });

  if (!UUID_SHAPE.test(input.reportId)) {
    throw refuse(`submitChecklist: invalid reportId ${input.reportId}`, 'Missing or invalid checklist submission id.');
  }
  if (!UUID_SHAPE.test(input.templateId)) {
    throw refuse(`submitChecklist: invalid templateId ${input.templateId}`, 'That checklist template could not be found.');
  }

  await advisoryLocksRepo.lockChecklistSubmit(tx, input.reportId);

  // Idempotent replay on the same reportId by the same person — checked BEFORE defaulting
  // businessDate or enforcing the date cutoff so a retry after midnight returns the first result.
  const existingById = await checklistsRepo.getReportById(tx, actor.orgId, input.reportId);
  if (existingById) {
    if (
      existingById.storeId === input.storeId &&
      existingById.templateId === input.templateId &&
      existingById.submittedBy === actor.personId &&
      (input.businessDate === undefined || existingById.businessDate === input.businessDate)
    ) {
      const items = await checklistsRepo.listReportItems(tx, actor.orgId, existingById.id);
      return { report: existingById, items };
    }
    throw refuse(`submitChecklist: reportId ${input.reportId} already belongs to another checklist`, 'That submission id is already used by another checklist.');
  }

  const now = clock?.now ?? new Date();
  const todayManila = toBusinessDate(now);
  const rawDate = input.businessDate ?? todayManila;
  const cutoffRule = await ruleValue(tx, actor.orgId, 'checklists.yesterday_cutoff_hour', todayManila);
  const cutoffHour = Number(cutoffRule.text);
  const verdict = checkChecklistDateWindow(rawDate, now, cutoffHour);
  if (!verdict.ok) {
    throw refuse(`submitChecklist: date ${rawDate} rejected (${verdict.reason})`, verdict.message);
  }
  const businessDate = verdict.businessDate;

  const template = await checklistsRepo.getTemplateById(tx, actor.orgId, input.templateId);
  if (!template || template.storeId !== input.storeId) {
    throw refuse(`submitChecklist: template ${input.templateId} not in store ${input.storeId}`, 'That checklist template does not belong to this store.');
  }
  if (!isDueOn(template, businessDate)) {
    throw refuse(
      `submitChecklist: template ${input.templateId} is not due on ${businessDate}`,
      businessDate < toBusinessDate(template.createdAt)
        ? 'That checklist did not exist yet on that date.'
        : 'That checklist template is retired and cannot be submitted.',
    );
  }
  await assertMaySubmitForPosition(tx, actor, input.storeId, template.positionId);

  const activeItems = await checklistsRepo.listTemplateItems(tx, actor.orgId, template.id, { activeOnly: true });
  if (activeItems.length === 0) {
    throw refuse(`submitChecklist: template ${template.id} has no active items`, 'That checklist template has no active items to submit.');
  }

  // Server-authoritative item matching: every submitted id must be an active item of THIS template,
  // no duplicates, and every active item must be answered.
  const activeById = new Map(activeItems.map((i) => [i.id, i]));
  const answerById = new Map<string, { done: boolean; fileId: string | null }>();
  for (const ans of input.items) {
    if (!activeById.has(ans.templateItemId)) {
      throw refuse(`submitChecklist: unknown templateItemId ${ans.templateItemId}`, 'One of the checklist items does not belong to this template.');
    }
    if (answerById.has(ans.templateItemId)) {
      throw refuse(`submitChecklist: duplicate templateItemId ${ans.templateItemId}`, 'Each checklist item can only be answered once.');
    }
    const tplItem = activeById.get(ans.templateItemId)!;
    const fileId = ans.fileId ? ans.fileId.trim() : null;
    if (ans.done && tplItem.needsPhoto && !fileId) {
      throw refuse(`submitChecklist: missing photo for item ${tplItem.id}`, `Attach a photo for "${tplItem.text}" before submitting.`);
    }
    if (fileId && !UUID_SHAPE.test(fileId)) {
      throw refuse(`submitChecklist: invalid fileId ${fileId}`, 'That photo is no longer available - pick it again.');
    }
    answerById.set(ans.templateItemId, { done: Boolean(ans.done), fileId });
  }
  if (answerById.size !== activeItems.length) {
    throw refuse('submitChecklist: not all template items answered', 'Answer every item on the checklist before submitting.');
  }

  const existingDay = await checklistsRepo.getReportByTemplateAndDate(tx, actor.orgId, template.id, businessDate);
  if (existingDay) {
    throw refuse(
      `submitChecklist: duplicate report for template ${template.id} on ${businessDate}`,
      'A checklist for this shift has already been submitted for that date.',
    );
  }

  let report: ChecklistReportRow;
  try {
    report = await checklistsRepo.insertReport(tx, {
      id: input.reportId,
      orgId: actor.orgId,
      storeId: input.storeId,
      templateId: template.id,
      businessDate,
      submittedBy: actor.personId,
      submittedAt: now,
    });
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw refuse(
        `submitChecklist: unique violation for template ${template.id} on ${businessDate}`,
        'A checklist for this shift has already been submitted for that date.',
      );
    }
    throw err;
  }

  // Copy text, needsPhoto, and sortOrder from the server's template items.
  const insertedItems = await checklistsRepo.insertReportItems(
    tx,
    activeItems.map((tplItem) => {
      const ans = answerById.get(tplItem.id)!;
      return {
        orgId: actor.orgId,
        storeId: input.storeId,
        reportId: report.id,
        templateItemId: tplItem.id,
        text: tplItem.text,
        needsPhoto: tplItem.needsPhoto,
        sortOrder: tplItem.sortOrder,
        done: ans.done,
        fileId: ans.fileId,
        sentBack: false,
        answeredBy: actor.personId,
      };
    }),
  );

  // Claim every attached checklist_photo so ownership, purpose, store, and 24h freshness are enforced
  // and the orphan sweep never deletes it.
  for (const item of insertedItems) {
    if (item.fileId) {
      await claimUpload(tx, actor, {
        fileId: item.fileId,
        purpose: 'checklist_photo',
        storeId: input.storeId,
        linkTo: item.id,
      });
    }
  }

  const orderedItems = await checklistsRepo.listReportItems(tx, actor.orgId, report.id);
  const doneCount = orderedItems.filter((i) => i.done).length;
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'checklist.submitted',
    storeId: input.storeId,
    entityId: report.id,
    before: null,
    after: {
      templateId: template.id,
      businessDate,
      itemCount: orderedItems.length,
      doneCount,
      notDoneCount: orderedItems.length - doneCount,
    },
    source: 'web',
  });

  return { report, items: orderedItems };
}

export interface SendBackChecklistInput {
  readonly reportId: string;
  readonly storeId: string;
  readonly note: string;
  readonly itemIds: readonly string[];
}

export async function sendBackChecklist(
  tx: Tx,
  actor: Actor,
  input: SendBackChecklistInput,
  clock?: ChecklistClock,
): Promise<ChecklistReportWithItems> {
  await authorize(tx, actor, 'review_checklist', { storeId: input.storeId });

  if (!UUID_SHAPE.test(input.reportId)) {
    throw refuse(`sendBackChecklist: invalid reportId ${input.reportId}`, 'That checklist report could not be found.');
  }
  const note = input.note.trim();
  if (note.length < 1 || note.length > 500) {
    throw refuse('sendBackChecklist: note missing or too long', 'Write a note (up to 500 characters) explaining what needs to be fixed.');
  }
  const uniqueIds = [...new Set(input.itemIds)];
  if (uniqueIds.length === 0) {
    throw refuse('sendBackChecklist: no items selected', 'Select at least one item to send back.');
  }

  const report = await checklistsRepo.getReportById(tx, actor.orgId, input.reportId, { forUpdate: true });
  if (!report || report.storeId !== input.storeId) {
    throw refuse(`sendBackChecklist: report ${input.reportId} not in store ${input.storeId}`, 'That checklist report could not be found at this store.');
  }
  if (report.status === 'accepted') {
    throw refuse(`sendBackChecklist: report ${report.id} already accepted`, 'An accepted checklist never changes.');
  }

  const existingItems = await checklistsRepo.listReportItems(tx, actor.orgId, report.id);
  const flagged = new Set(uniqueIds);

  // Idempotent replay of the exact same send-back by the same person.
  if (report.status === 'sent_back') {
    const currentSentBack = new Set(existingItems.filter((i) => i.sentBack).map((i) => i.id));
    if (report.decidedBy === actor.personId && report.managerNote === note && sameStringSet(currentSentBack, flagged)) {
      return { report, items: existingItems };
    }
    throw refuse(`sendBackChecklist: report ${report.id} is already sent_back`, 'Only a submitted checklist can be sent back.');
  }

  const existingIds = new Set(existingItems.map((i) => i.id));
  for (const id of uniqueIds) {
    if (!existingIds.has(id)) {
      throw refuse(`sendBackChecklist: unknown item ${id} on report ${report.id}`, 'One of the selected items does not belong to this checklist.');
    }
  }

  const now = clock?.now ?? new Date();
  const updatedReport = await checklistsRepo.updateReport(tx, actor.orgId, report.id, {
    status: 'sent_back',
    decidedBy: actor.personId,
    decidedAt: now,
    managerNote: note,
    updatedAt: now,
  });

  for (const item of existingItems) {
    const want = flagged.has(item.id);
    if (item.sentBack !== want) {
      await checklistsRepo.updateReportItem(tx, actor.orgId, item.id, { sentBack: want, updatedAt: now });
    }
  }

  const orderedItems = await checklistsRepo.listReportItems(tx, actor.orgId, report.id);
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'checklist.sent_back',
    storeId: input.storeId,
    entityId: report.id,
    before: { status: report.status, managerNote: report.managerNote ? capAuditText(report.managerNote) : null },
    after: { status: 'sent_back', managerNote: capAuditText(note), sentBackItemIds: uniqueIds },
    source: 'web',
  });

  return { report: updatedReport, items: orderedItems };
}

export interface ResubmitChecklistItemInput {
  readonly itemId: string;
  readonly done: boolean;
  readonly fileId?: string | null;
}

export interface ResubmitChecklistInput {
  readonly reportId: string;
  readonly storeId: string;
  readonly items: readonly ResubmitChecklistItemInput[];
}

export async function resubmitChecklist(
  tx: Tx,
  actor: Actor,
  input: ResubmitChecklistInput,
  clock?: ChecklistClock,
): Promise<ChecklistReportWithItems> {
  await authorize(tx, actor, 'submit_checklist', { storeId: input.storeId });

  if (!UUID_SHAPE.test(input.reportId)) {
    throw refuse(`resubmitChecklist: invalid reportId ${input.reportId}`, 'That checklist report could not be found.');
  }

  const report = await checklistsRepo.getReportById(tx, actor.orgId, input.reportId, { forUpdate: true });
  if (!report || report.storeId !== input.storeId) {
    throw refuse(`resubmitChecklist: report ${input.reportId} not in store ${input.storeId}`, 'That checklist report could not be found at this store.');
  }
  if (report.status === 'accepted') {
    throw refuse(`resubmitChecklist: report ${report.id} already accepted`, 'An accepted checklist never changes.');
  }

  const template = await checklistsRepo.getTemplateById(tx, actor.orgId, report.templateId);
  if (template) {
    await assertMaySubmitForPosition(tx, actor, input.storeId, template.positionId);
  }

  const existingItems = await checklistsRepo.listReportItems(tx, actor.orgId, report.id);
  const byId = new Map(existingItems.map((i) => [i.id, i]));

  // Idempotent replay of a resubmit by the same person after the report already returned to `submitted`.
  if (report.status === 'submitted') {
    const anyStillSentBack = existingItems.some((i) => i.sentBack);
    const replayMatches =
      report.managerNote !== null &&
      !anyStillSentBack &&
      input.items.length > 0 &&
      input.items.every((ans) => {
        const existing = byId.get(ans.itemId);
        if (!existing) return false;
        const wantFile = ans.fileId === undefined ? existing.fileId : (ans.fileId ? ans.fileId.trim() : null);
        return existing.answeredBy === actor.personId && existing.done === Boolean(ans.done) && existing.fileId === wantFile;
      });
    if (replayMatches) {
      return { report, items: existingItems };
    }
    throw refuse(`resubmitChecklist: report ${report.id} is submitted`, 'Only a sent-back checklist can be resubmitted.');
  }

  const sentBackIds = new Set(existingItems.filter((i) => i.sentBack).map((i) => i.id));
  const seen = new Set<string>();
  const updates: Array<{
    existing: ChecklistReportItemRow;
    done: boolean;
    nextFileId: string | null;
    newClaimFileId: string | null;
  }> = [];

  for (const ans of input.items) {
    const existing = byId.get(ans.itemId);
    if (!existing) {
      throw refuse(`resubmitChecklist: unknown item ${ans.itemId} on report ${report.id}`, 'One of the checklist items does not belong to this report.');
    }
    if (seen.has(ans.itemId)) {
      throw refuse(`resubmitChecklist: duplicate item ${ans.itemId}`, 'Each checklist item can only be updated once.');
    }
    if (!existing.sentBack) {
      throw refuse(`resubmitChecklist: item ${ans.itemId} was not sent back`, 'Only items that were sent back can be changed.');
    }
    seen.add(ans.itemId);

    const supplied = ans.fileId === undefined ? existing.fileId : (ans.fileId ? ans.fileId.trim() : null);
    if (supplied && !UUID_SHAPE.test(supplied)) {
      throw refuse(`resubmitChecklist: invalid fileId ${supplied}`, 'That photo is no longer available - pick it again.');
    }
    if (ans.done && existing.needsPhoto && !supplied) {
      throw refuse(`resubmitChecklist: missing photo for item ${existing.id}`, `Attach a photo for "${existing.text}" before resubmitting.`);
    }

    const newClaimFileId = supplied && supplied !== existing.fileId ? supplied : null;
    updates.push({
      existing,
      done: Boolean(ans.done),
      nextFileId: supplied,
      newClaimFileId,
    });
  }

  if (seen.size !== sentBackIds.size) {
    throw refuse('resubmitChecklist: not all sent-back items addressed', 'Update every item that was sent back before resubmitting.');
  }

  const now = clock?.now ?? new Date();
  for (const u of updates) {
    if (u.newClaimFileId) {
      await claimUpload(tx, actor, {
        fileId: u.newClaimFileId,
        purpose: 'checklist_photo',
        storeId: input.storeId,
        linkTo: u.existing.id,
      });
    }
    // Keep any replaced photo linked while the report is still in review; acceptChecklist releases
    // superseded photos once the report is accepted.
    await checklistsRepo.updateReportItem(tx, actor.orgId, u.existing.id, {
      done: u.done,
      fileId: u.nextFileId,
      sentBack: false,
      answeredBy: actor.personId,
      updatedAt: now,
    });
  }

  const updatedReport = await checklistsRepo.updateReport(tx, actor.orgId, report.id, {
    status: 'submitted',
    submittedAt: now,
    decidedBy: null,
    decidedAt: null,
    updatedAt: now,
  });

  const orderedItems = await checklistsRepo.listReportItems(tx, actor.orgId, report.id);
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'checklist.resubmitted',
    storeId: input.storeId,
    entityId: report.id,
    before: { status: 'sent_back' },
    after: { status: 'submitted', updatedItemIds: updates.map((u) => u.existing.id) },
    source: 'web',
  });

  return { report: updatedReport, items: orderedItems };
}

export interface AcceptChecklistInput {
  readonly reportId: string;
  readonly storeId: string;
}

export async function acceptChecklist(
  tx: Tx,
  actor: Actor,
  input: AcceptChecklistInput,
  clock?: ChecklistClock,
): Promise<ChecklistReportWithItems> {
  await authorize(tx, actor, 'review_checklist', { storeId: input.storeId });

  if (!UUID_SHAPE.test(input.reportId)) {
    throw refuse(`acceptChecklist: invalid reportId ${input.reportId}`, 'That checklist report could not be found.');
  }

  const report = await checklistsRepo.getReportById(tx, actor.orgId, input.reportId, { forUpdate: true });
  if (!report || report.storeId !== input.storeId) {
    throw refuse(`acceptChecklist: report ${input.reportId} not in store ${input.storeId}`, 'That checklist report could not be found at this store.');
  }

  const existingItems = await checklistsRepo.listReportItems(tx, actor.orgId, report.id);
  if (report.status === 'accepted') {
    // Idempotent replay by the same person who accepted it.
    if (report.decidedBy === actor.personId) {
      return { report, items: existingItems };
    }
    throw refuse(`acceptChecklist: report ${report.id} already accepted`, 'This checklist has already been accepted.');
  }
  if (report.status !== 'submitted') {
    throw refuse(`acceptChecklist: report ${report.id} is ${report.status}`, 'A sent-back checklist must be resubmitted before it can be accepted.');
  }
  if (report.submittedBy === actor.personId || existingItems.some((i) => i.answeredBy === actor.personId)) {
    throw refuse(
      `acceptChecklist: actor ${actor.personId} submitted or answered an item on report ${report.id}`,
      'You cannot accept a checklist you submitted or filled in yourself.',
    );
  }

  const now = clock?.now ?? new Date();
  const updatedReport = await checklistsRepo.updateReport(tx, actor.orgId, report.id, {
    status: 'accepted',
    decidedBy: actor.personId,
    decidedAt: now,
    updatedAt: now,
  });

  // Release any photos that were replaced during earlier send-back/resubmit rounds now that the
  // report is accepted and final.
  const activeFileIds = existingItems.map((i) => i.fileId).filter((id): id is string => id !== null);
  const superseded = await checklistsRepo.listSupersededChecklistFiles(
    tx,
    actor.orgId,
    existingItems.map((i) => i.id),
    activeFileIds,
  );
  for (const oldFileId of superseded) {
    await filesRepo.releaseFile(tx, actor.orgId, oldFileId);
  }

  const orderedItems = await checklistsRepo.listReportItems(tx, actor.orgId, report.id);
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'checklist.accepted',
    storeId: input.storeId,
    entityId: report.id,
    before: { status: 'submitted' },
    after: { status: 'accepted', decidedBy: actor.personId },
    source: 'web',
  });

  return { report: updatedReport, items: orderedItems };
}
