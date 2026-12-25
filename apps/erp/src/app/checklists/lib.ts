/** T-779 / WO-16 - the reads of the checklist screens. What is due, what was sent and whether the day still takes a submit are the domain's answers. */
import type { Actor } from '@shareat/auth';
import { parseBusinessDate, toBusinessDate } from '@shareat/core/datetime';
import { checklistsRepo, employmentRepo, schema, type Tx } from '@shareat/db';
import { checkChecklistDateWindow, listDueChecklists, ruleValue } from '@shareat/domain';
import { inArray } from 'drizzle-orm';
import { canAct } from '@/lib/action-access';

export function readDate(raw: string | undefined): string {
  try {
    return raw ? parseBusinessDate(raw) : toBusinessDate();
  } catch {
    return toBusinessDate();
  }
}

export async function peopleByIds(tx: Tx, ids: readonly string[]) {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return [];
  return tx.select({ id: schema.persons.id, displayName: schema.persons.displayName }).from(schema.persons).where(inArray(schema.persons.id, unique));
}

export async function loadDay(tx: Tx, actor: Actor, storeId: string, businessDate: string) {
  const result = await listDueChecklists(tx, actor, { storeId, businessDate });
  const reports = [...result.submitted, ...result.sentBack, ...result.accepted];
  const templates = await checklistsRepo.listTemplatesForStore(tx, actor.orgId, storeId);
  const positions = await employmentRepo.listPositions(tx, actor.orgId, storeId);
  const people = await peopleByIds(tx, reports.map((r) => r.report.submittedBy));
  return {
    result,
    reports,
    templates,
    positions,
    people,
    hasList: templates.some((t) => t.isActive),
    canManage: await canAct(tx, actor, 'settings/checklists/actions.ts:saveChecklistAction', storeId),
  };
}

/** The domain's verdict on sending for this day now, with its own words when it says no. */
export async function dateWindow(tx: Tx, orgId: string, businessDate: string) {
  const cutoff = await ruleValue(tx, orgId, 'checklists.yesterday_cutoff_hour', toBusinessDate());
  return checkChecklistDateWindow(businessDate, new Date(), Number(cutoff.text));
}
