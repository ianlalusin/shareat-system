/**
 * T-741 S3 (migration 0349) - the company reason lists the POS offers (cancel a line, void a table, kitchen cancel, unlock a bill, decline a birthday song, reject a discount claim),
 * edited on Settings > Reason lists (`/settings/reasons`). Spec: C:\shareat\741-spec.md "S3".
 *
 * Capability `manage_business_rules`, org scope (admin and super-admin; a manager and a cashier are refused). `authorize()` is the first statement of every function that reads the screen's
 * list or writes; every write is audited against entity `reason_options` (`reason_option.created`, `reason_option.updated`). A repeat that changes nothing writes nothing and answers `unchanged`.
 *
 * "Other" is not a row: it is a UI constant the tablet appends for the four typed lists. birthday_decline and claim_reject never take free text, so the LAST active reason of those two lists
 * cannot be switched off (the cashier would have no way to answer). A reason is switched off, never deleted.
 *
 * `activeReasonsForOrg` is the snapshot's reader (no actor: the tablet is paired, the snapshot builder judged the pairing). `activeReasonLabel` is what a server action calls to turn a `reasonId`
 * the tablet sent into the sentence that is stored: an inactive, unknown or other-list id answers null.
 */
import { authorize, type Actor } from '@shareat/auth';
import { auditLogRepo, reasonOptionsRepo, type Tx } from '@shareat/db';
import { uniqueConstraintOf } from '@shareat/db/pg-error';
import { SETTINGS_REASON_RULES } from '../field-rules/settings';
import { assertFieldRules } from '../shared/field-rules-assert';
import { gone, refuse } from '../shared/refusal';
import { uuidInput } from './shared';
import { REASON_KEEP_ONE_KINDS, REASON_KINDS, SEATING_COUNTS_MAX, type ReasonKindKey } from './rules-leaf';

const CAPABILITY = 'manage_business_rules' as const;

export const REASON_NEEDS_WORDS = 'A reason needs words, up to 80 characters.';
export const REASON_DUPLICATE = 'That list already has this reason.';
export const REASON_ORDER_BAD = 'Order must be a whole number from 0 to 999.';
export const REASON_CHOOSE_LIST = 'Choose a list.';
export const REASON_KEEP_ONE = 'Keep at least one active reason in this list.';
export const SEATING_COUNTS_FULL = `Keep at most ${SEATING_COUNTS_MAX} seating counts on.`;

/** T-775: at most four counts may be on; the list is locked first so two admins take turns. */
async function assertSeatingRoom(tx: Tx, orgId: string): Promise<void> {
  await reasonOptionsRepo.lockKind(tx, orgId, 'seating_count');
  if ((await reasonOptionsRepo.countActiveOfKind(tx, orgId, 'seating_count')) >= SEATING_COUNTS_MAX) throw refuse('reason options: seating_count is full', SEATING_COUNTS_FULL);
}

export interface ReasonOptionView {
  readonly id: string;
  readonly kind: ReasonKindKey;
  readonly label: string;
  readonly sortOrder: number;
  readonly active: boolean;
}

const view = (r: { id: string; kind: ReasonKindKey; label: string; sortOrder: number; active: boolean }): ReasonOptionView => ({ id: r.id, kind: r.kind, label: r.label, sortOrder: r.sortOrder, active: r.active });

function cleanKind(kind: unknown): ReasonKindKey {
  if (typeof kind !== 'string' || !(REASON_KINDS as readonly string[]).includes(kind)) throw refuse(`reason options: unknown list ${String(kind)}`, REASON_CHOOSE_LIST);
  return kind as ReasonKindKey;
}

/** The words and the order judged by the one rule set the form shows. A blank order is not a number: the caller decides its default BEFORE this. */
function cleanFields(label: unknown, sortOrder: unknown): { label: string; sortOrder: number } {
  const v = assertFieldRules(SETTINGS_REASON_RULES, { label: typeof label === 'string' ? label : '', sortOrder: typeof sortOrder === 'number' ? String(sortOrder) : typeof sortOrder === 'string' ? sortOrder : '' });
  return { label: (v.label ?? '').trim(), sortOrder: Number(v.sortOrder) };
}

function constraintOf(err: unknown): string | undefined {
  return uniqueConstraintOf(err);
}

/** A race past the pre-check lands on the unique index: say it in words. */
function translate(err: unknown): never {
  if (constraintOf(err) === 'reason_options_org_kind_label_unique') throw refuse('reason options: reason_options_org_kind_label_unique', REASON_DUPLICATE);
  throw err;
}

/** Every reason of the company, inactive ones too, by list, order and label. The screen's read. */
export async function listReasonOptions(tx: Tx, actor: Actor): Promise<ReasonOptionView[]> {
  await authorize(tx, actor, CAPABILITY, {});
  return (await reasonOptionsRepo.listAll(tx, actor.orgId)).map(view);
}

export async function createReasonOption(tx: Tx, actor: Actor, input: { kind: unknown; label: unknown; sortOrder?: unknown }): Promise<{ id: string }> {
  await authorize(tx, actor, CAPABILITY, {});
  const kind = cleanKind(input.kind);
  // No order typed: the new reason goes to the end of its list (the last one's order + 10, at most 999).
  const typedOrder = input.sortOrder === undefined || input.sortOrder === null || (typeof input.sortOrder === 'string' && input.sortOrder.trim() === '') ? undefined : input.sortOrder;
  let sortOrder = typedOrder;
  if (sortOrder === undefined) {
    const last = (await reasonOptionsRepo.listAll(tx, actor.orgId)).filter((r) => r.kind === kind).reduce((m, r) => Math.max(m, r.sortOrder), 0);
    sortOrder = Math.min(last + 10, 999);
  }
  const clean = cleanFields(input.label, sortOrder);
  if (await reasonOptionsRepo.findSameLabel(tx, actor.orgId, kind, clean.label)) throw refuse(`reason options: ${kind} already has "${clean.label}"`, REASON_DUPLICATE);
  if (kind === 'seating_count') await assertSeatingRoom(tx, actor.orgId);
  let row;
  try {
    row = await reasonOptionsRepo.insert(tx, { orgId: actor.orgId, kind, label: clean.label, sortOrder: clean.sortOrder, by: actor.personId });
  } catch (err) {
    translate(err);
  }
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'reason_option.created',
    storeId: null,
    entityId: row.id,
    before: null,
    after: { kind, label: clean.label, sortOrder: clean.sortOrder, active: true },
    source: 'web',
  });
  return { id: row.id };
}

/** Rename, reorder, switch off or on. Only the fields given change; nothing changing writes nothing (`unchanged`). */
export async function updateReasonOption(tx: Tx, actor: Actor, input: { id: unknown; label?: unknown; sortOrder?: unknown; active?: unknown }): Promise<{ outcome: 'changed' | 'unchanged'; id: string }> {
  await authorize(tx, actor, CAPABILITY, {});
  const id = uuidInput(input.id, 'That reason');
  if (input.active === false) {
    // Lock the whole kind first, so two admins can't deadlock (each switching off a different row of the same list).
    const peek = await reasonOptionsRepo.getById(tx, actor.orgId, id);
    if (peek && (REASON_KEEP_ONE_KINDS as readonly string[]).includes(peek.kind)) await reasonOptionsRepo.lockKind(tx, actor.orgId, peek.kind);
  }
  const before = await reasonOptionsRepo.getById(tx, actor.orgId, id, true);
  if (!before) throw gone(`reason options: ${id} not in org`, 'reason');
  const clean = cleanFields(input.label === undefined ? before.label : input.label, input.sortOrder === undefined ? before.sortOrder : input.sortOrder);
  if (input.active !== undefined && typeof input.active !== 'boolean') throw refuse('reason options: active is not a boolean', 'Choose on or off.');
  const active = input.active === undefined ? before.active : input.active;
  if (clean.label === before.label && clean.sortOrder === before.sortOrder && active === before.active) return { outcome: 'unchanged', id };
  if (before.active && !active && (REASON_KEEP_ONE_KINDS as readonly string[]).includes(before.kind)) {
    if ((await reasonOptionsRepo.countActiveOfKind(tx, actor.orgId, before.kind)) <= 1) {
      throw refuse(`reason options: ${before.kind} would have no active reason`, REASON_KEEP_ONE);
    }
  }
  if (!before.active && active && before.kind === 'seating_count') await assertSeatingRoom(tx, actor.orgId);
  if (clean.label.toLowerCase() !== before.label.trim().toLowerCase() && (await reasonOptionsRepo.findSameLabel(tx, actor.orgId, before.kind, clean.label, before.id))) {
    throw refuse(`reason options: ${before.kind} already has "${clean.label}"`, REASON_DUPLICATE);
  }
  try {
    await reasonOptionsRepo.update(tx, actor.orgId, before.id, { label: clean.label, sortOrder: clean.sortOrder, active, by: actor.personId });
  } catch (err) {
    translate(err);
  }
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'reason_option.updated',
    storeId: null,
    entityId: before.id,
    before: { kind: before.kind, label: before.label, sortOrder: before.sortOrder, active: before.active },
    after: { kind: before.kind, label: clean.label, sortOrder: clean.sortOrder, active },
    source: 'web',
  });
  return { outcome: 'changed', id };
}

/** The company's active reasons, ordered by sort_order and then label: what the POS snapshot carries as `body.reasons`. */
export async function activeReasonsForOrg(tx: Tx, orgId: string): Promise<{ id: string; kind: ReasonKindKey; label: string }[]> {
  return (await reasonOptionsRepo.listActive(tx, orgId)).map((r) => ({ id: r.id, kind: r.kind, label: r.label }));
}

/** The stored sentence of an ACTIVE reason of this list, or null (not a uuid, unknown, inactive, another list's, another company's). The caller authorizes first. */
export async function activeReasonLabel(tx: Tx, orgId: string, kind: ReasonKindKey, reasonId: unknown): Promise<string | null> {
  if (typeof reasonId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(reasonId)) return null;
  const row = await reasonOptionsRepo.getActiveOfKind(tx, orgId, kind, reasonId.toLowerCase());
  return row ? row.label : null;
}
