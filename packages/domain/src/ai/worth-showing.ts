/** T-807 - which stored models the hub leaves off its screen, and which it calls new. Display only: the rows stay, and replacement sees all of them. */
import { catalogueModel, offeredModel } from '@shareat/ai';

export interface ShownRow {
  readonly provider: string;
  readonly model: string;
  readonly active: boolean;
  readonly lastTestOk: boolean | null;
  readonly centsIn: number | null;
  readonly family: string | null;
  readonly releasedAt: Date | null;
  readonly foundAt: Date | null;
  readonly retiredAt: Date | null;
}

const NEW_FOR_MS = 30 * 24 * 60 * 60 * 1000;

const familyOf = (r: ShownRow): string | null => r.family ?? catalogueModel(r.provider, r.model)?.family ?? null;

/** The first list read stamps everything it finds with one time, so only a later stamp is news. */
function foundAfterFirstRead(row: ShownRow, rows: readonly ShownRow[]): boolean {
  const at = row.foundAt?.getTime();
  return at !== undefined && rows.some((r) => r.provider === row.provider && r.foundAt !== null && r.foundAt.getTime() < at);
}

export function isNewModel(row: ShownRow, rows: readonly ShownRow[], now: Date = new Date()): boolean {
  return foundAfterFirstRead(row, rows) && now.getTime() - row.foundAt!.getTime() < NEW_FOR_MS;
}

export function isLeftOut(row: ShownRow, rows: readonly ShownRow[]): boolean {
  if (row.active) return false;
  if (catalogueModel(row.provider, row.model)?.noLongerOffered) return true;
  if (offeredModel(row.provider, row.model) || row.lastTestOk !== null || row.centsIn !== null) return false;
  const family = familyOf(row);
  if (family === null) return !row.model.endsWith('-latest') && !foundAfterFirstRead(row, rows);
  const at = row.releasedAt?.getTime();
  if (at === undefined) return true;
  return rows.some((r) => {
    if (r.provider !== row.provider || r.model === row.model || familyOf(r) !== family) return false;
    // a gone model from the code list is stored with no date: it must not hide every newer one
    if (r.releasedAt === null) return r.retiredAt === null;
    return r.releasedAt.getTime() >= at;
  });
}
