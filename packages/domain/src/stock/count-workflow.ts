/**
 * The count-session WORKFLOW — T-169 / DEF-135 (2026-09-03).
 *
 * `count-sessions.ts` (this same directory) is the tested ENGINE: `commitCountSession` takes a
 * flat list of counted lines and posts the variance. It has no `authorize()` call and knows
 * nothing about a session's status, its rooms, or who may open one — by design, so the two stay
 * independently testable (docs/tasks/169 "do not change the engine").
 *
 * **This file is everything the engine deliberately leaves out**: open a session (freeze the
 * rooms), record one counted line at a time, advance the session's status, commit (which calls
 * straight into the engine), and cancel. It is the only caller `commitCountSession` has today.
 *
 * ## ⭐ Why a room-frozen refusal is THROWN, not returned
 *
 * `count_session_locations_one_active_trg` is the ONLY place "already frozen" is decided (the
 * migration's own header explains why it could not be a partial unique index). Pre-checking here
 * and then inserting would read the same fact twice with a race between the two reads — the
 * database is the single source of truth, so `openCountSession` lets the trigger's exception
 * propagate. `apps/erp/.../inventory/counts/actions.ts` translates the message for the screen,
 * the same shape `commissary/catalogue/actions.ts` already uses for its own trigger messages.
 *
 * ## ⚠️ `bypass_count_freeze` has no caller here, on purpose
 *
 * The capability is declared (`packages/auth/src/capabilities.ts`) but nothing in this pass sets
 * `app.bypass_count_freeze` — docs/tasks/169 says so explicitly ("not used in this pass"). Every
 * writer in this module is an ordinary actor working the count itself; an admin override for a
 * writer OTHER than the count (e.g. an emergency usage post into a frozen room) is a capability
 * with no caller yet, same shape as `allocate_stock` (T-160).
 */
import { authorize, type Actor } from '@shareat/auth';
import { auditLogRepo, countSessionsRepo, type Tx } from '@shareat/db';
import { FREEZING_STATUSES } from '@shareat/db/schema';
import { commitCountSession, type CountLineInput, type VarianceLine } from './count-sessions';
import { INVENTORY_ACCOUNT_BY_ITEM_KIND } from './receipt-posting';
import { quantity, type Quantity } from './quantity';
import { assertFieldRules } from '../shared/field-rules-assert';
import { INVENTORY_COUNT_LINE_RULES, INVENTORY_COUNT_OPEN_RULES } from '../field-rules/inventory';
import { parseRequiredQuantity } from './quantity-field';
import { refuse } from '../shared/refusal';
import { cancelExpiredCounts, COUNT_EXPIRED_REASON, countTimeLimits } from './count-expiry';

// -------------------------------------------------------------------------------------------
// Freeze timer (Ian, 22 Dec 2026) - the limits are business rules and the deadline is set by the DATABASE clock: see ./count-expiry.ts.
// The two helpers below are for what a SCREEN shows only; every decision (refuse, cancel, unfreeze) is made in SQL.
// -------------------------------------------------------------------------------------------

/** A count that was cancelled because its time ran out (closed at or after its deadline), as against one a person cancelled early. Display only. */
export function wasCancelledByTimeLimit(row: {
  readonly status: unknown;
  readonly expiresAt?: Date | string | null;
  readonly closedAt?: Date | string | null;
}): boolean {
  if (row.status !== 'cancelled' || !row.expiresAt || !row.closedAt) return false;
  return new Date(row.closedAt).getTime() >= new Date(row.expiresAt).getTime();
}

/** The count page warns when less than this is left. */
export const COUNT_TIME_WARNING_MS = 60 * 60_000;

export function formatCountTimeLeft(
  expiresAt: Date | string | null | undefined,
  now: Date = new Date(),
): string | null {
  if (!expiresAt) return null;
  const end = expiresAt instanceof Date ? expiresAt : new Date(expiresAt);
  if (Number.isNaN(end.getTime())) return null;
  const diffMs = end.getTime() - now.getTime();
  if (diffMs <= 0) return 'Time limit reached';
  const totalMinutes = Math.ceil(diffMs / 60_000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours === 0) return `${minutes}m left`;
  if (minutes === 0) return `${hours}h left`;
  return `${hours}h ${minutes}m left`;
}

/**
 * A write to a count that is past its limit but not yet swept: cancel it NOW (same guarded statement as the sweep) and refuse. It RETURNS, never throws:
 * a throw would roll the cancel back with the transaction and leave the room frozen.
 */
async function refuseExpired(tx: Tx, orgId: string, sessionId: string): Promise<{ readonly ok: false; readonly reason: string }> {
  await cancelExpiredCounts(tx, orgId, { source: 'web', sessionId });
  return { ok: false, reason: COUNT_EXPIRED_REASON };
}

// -------------------------------------------------------------------------------------------
// Open — freezes every named room the moment the rooms row is written (the trigger, not this file)
// -------------------------------------------------------------------------------------------

export interface OpenCountSessionInput {
  readonly storeId: string;
  readonly locationIds: readonly string[];
  /** YYYY-MM-DD. */
  readonly countedOn: string;
  readonly note?: string | null;
  /** Time limit in whole minutes. Absent = the `stock.count_time_limit_default_hours` rule; more than `stock.count_time_limit_max_hours` is refused. */
  readonly durationMinutes?: number | null;
  /** The open form's two time boxes as typed. Judged after the gate; when either is filled they set the limit. */
  readonly timeBoxes?: { readonly durationHours: string; readonly durationMinutes: string };
}

export type OpenCountSessionOutcome =
  | { readonly ok: true; readonly sessionId: string }
  | { readonly ok: false; readonly reason: string };

export async function openCountSession(
  tx: Tx,
  actor: Actor,
  input: OpenCountSessionInput,
): Promise<OpenCountSessionOutcome> {
  await authorize(tx, actor, 'open_count_session', { storeId: input.storeId });
  // T-440 S9: the field check runs AFTER the gate, so a caller without the right is refused, never told what is wrong.
  const typed = assertFieldRules(INVENTORY_COUNT_OPEN_RULES, {
    countedOn: input.countedOn,
    durationHours: input.timeBoxes?.durationHours ?? '',
    durationMinutes: input.timeBoxes?.durationMinutes ?? '',
  });
  const boxesBlank = typed.durationHours === null && typed.durationMinutes === null;
  const askedMinutes = boxesBlank ? input.durationMinutes : Number(typed.durationHours ?? 0) * 60 + Number(typed.durationMinutes ?? 0);

  const locationIds = [...new Set(input.locationIds)];
  if (locationIds.length === 0) {
    return { ok: false, reason: 'a count session needs at least one room' };
  }

  const active = await countSessionsRepo.listActiveLocationsLike(tx, input.storeId);
  const activeIds = new Set(active.map((l) => l.id));
  const notActive = locationIds.filter((id) => !activeIds.has(id));
  if (notActive.length > 0) {
    return {
      ok: false,
      reason: `room(s) not active in this store: ${notActive.join(', ')}`,
    };
  }

  const limits = await countTimeLimits(tx, actor.orgId);
  const minutes = askedMinutes ?? limits.defaultHours * 60;
  if (!Number.isInteger(minutes) || minutes < 1) return { ok: false, reason: 'A count needs a time limit of at least 1 minute.' };
  if (minutes > limits.maxHours * 60) {
    return { ok: false, reason: `A count can stay open for at most ${limits.maxHours} hours. Ask for less time, or ask an administrator to raise the limit.` };
  }

  // ⚠️ NOT wrapped in try/catch — see this file's header. A room already frozen throws the
  // trigger's own exception, and the caller (actions.ts) translates it for the screen.
  const { id } = await countSessionsRepo.insertCountSession(tx, {
    orgId: actor.orgId,
    storeId: input.storeId,
    countedOn: input.countedOn,
    note: input.note ?? null,
    openedBy: actor.personId,
    timeLimitMinutes: minutes,
    locationIds,
  });

  return { ok: true, sessionId: id };
}

// -------------------------------------------------------------------------------------------
// Record — one counted line. Staff-open: counting is floor work (record_stock_movement).
// -------------------------------------------------------------------------------------------

export interface RecordCountInput {
  readonly sessionId: string;
  readonly itemId: string;
  readonly locationId: string;
  /** ⭐ Zero is a real, meaningful answer — see count-sessions.ts schema header. T-371 S3: the raw typed figure (a
   *  `Quantity` is one too), parsed here after `authorize()`; a blank is refused, never read as zero. */
  readonly countedQuantity: string;
}

export type RecordCountOutcome =
  | { readonly ok: true; readonly lineId: string }
  | { readonly ok: false; readonly reason: string };

/** ⛔ Negative is refused by `count_lines_counted_non_negative_check`, not re-checked here — the
 *  database already owns that rule (bible: "do not re-implement a rule the database enforces"). */
export async function recordCount(
  tx: Tx,
  actor: Actor,
  input: RecordCountInput,
): Promise<RecordCountOutcome> {
  await countSessionsRepo.lockCountSession(tx, actor.orgId, input.sessionId);
  const session = await countSessionsRepo.getCountSession(tx, actor.orgId, input.sessionId);
  if (!session) return { ok: false, reason: `count session ${input.sessionId} does not exist` };

  await authorize(tx, actor, 'record_stock_movement', { storeId: session.storeId });
  if (session.expired) return refuseExpired(tx, actor.orgId, session.id);
  assertFieldRules(INVENTORY_COUNT_LINE_RULES, { itemId: input.itemId, locationId: input.locationId, countedQuantity: input.countedQuantity });
  const countedQuantity = parseRequiredQuantity(input.countedQuantity, 'recordCount: the counted quantity', 'Counted quantity');

  if (!isWritable(session.status)) {
    return {
      ok: false,
      reason: `count session ${input.sessionId} is ${session.status} — counting is closed`,
    };
  }
  if (!session.locations.some((l) => l.id === input.locationId)) {
    return { ok: false, reason: `room ${input.locationId} is not one of this session's rooms` };
  }

  const { id } = await countSessionsRepo.upsertCountLine(tx, {
    sessionId: input.sessionId,
    itemId: input.itemId,
    locationId: input.locationId,
    countedQuantity,
    countedBy: actor.personId,
  });

  // ⭐ open → counting on the FIRST line, once, per invariant in docs/tasks/169.
  if (session.status === 'open') {
    await countSessionsRepo.setCountSessionStatus(tx, input.sessionId, 'counting');
  }

  return { ok: true, lineId: id };
}

/** A box cleared on the screen: the draft line goes. A typed 0 is a line, not a clear. */
export async function clearCountLine(
  tx: Tx,
  actor: Actor,
  input: { readonly sessionId: string; readonly itemId: string; readonly locationId: string },
): Promise<{ readonly ok: true } | { readonly ok: false; readonly reason: string }> {
  await countSessionsRepo.lockCountSession(tx, actor.orgId, input.sessionId);
  const session = await countSessionsRepo.getCountSession(tx, actor.orgId, input.sessionId);
  if (!session) return { ok: false, reason: `count session ${input.sessionId} does not exist` };

  await authorize(tx, actor, 'record_stock_movement', { storeId: session.storeId });
  if (session.expired) return refuseExpired(tx, actor.orgId, session.id);
  if (!isWritable(session.status)) {
    return { ok: false, reason: `count session ${input.sessionId} is ${session.status} — counting is closed` };
  }
  if (!session.locations.some((l) => l.id === input.locationId)) {
    return { ok: false, reason: `room ${input.locationId} is not one of this session's rooms` };
  }
  await countSessionsRepo.deleteCountLine(tx, input.sessionId, input.itemId, input.locationId);
  return { ok: true };
}

function isWritable(status: string): boolean {
  return status === 'open' || status === 'counting' || status === 'reviewing';
}

// -------------------------------------------------------------------------------------------
// Save all (T-783): the blanks the books show stock for become 0, then the count is committed, in ONE transaction
// -------------------------------------------------------------------------------------------

export interface CountBlank {
  /** `itemId:locationId` */
  readonly key: string;
  readonly itemId: string;
  readonly locationId: string;
  readonly name: string;
  readonly room: string;
}

async function blanksOf(tx: Tx, sessionId: string, locationIds: readonly string[]) {
  const lines = await countSessionsRepo.listCountLines(tx, sessionId);
  const expected = await countSessionsRepo.expectedItemsAt(tx, locationIds);
  const counted = new Set(lines.map((l) => `${l.itemId}:${l.locationId}`));
  const blanks: CountBlank[] = expected
    .filter((e) => !counted.has(`${e.itemId}:${e.locationId}`))
    .map((e) => ({ key: `${e.itemId}:${e.locationId}`, itemId: e.itemId, locationId: e.locationId, name: e.itemName, room: e.locationName }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.room.localeCompare(b.room));
  return { counted: lines.length, blanks };
}

export type CountBlanksOutcome =
  | { readonly ok: true; readonly counted: number; readonly blanks: readonly CountBlank[] }
  | { readonly ok: false; readonly reason: string };

/** What the Save all dialog shows. Writes nothing but the cancel of an expired count. */
export async function countBlanks(tx: Tx, actor: Actor, input: { readonly sessionId: string }): Promise<CountBlanksOutcome> {
  const session = await countSessionsRepo.getCountSession(tx, actor.orgId, input.sessionId);
  if (!session) return { ok: false, reason: `count session ${input.sessionId} does not exist` };
  await authorize(tx, actor, 'commit_count', { storeId: session.storeId });
  if (session.expired) return refuseExpired(tx, actor.orgId, session.id);
  if (!isWritable(session.status)) return { ok: false, reason: `count session ${input.sessionId} is ${session.status} — nothing to save` };
  return { ok: true, ...(await blanksOf(tx, session.id, session.locations.map((l) => l.id))) };
}

export type SaveAllCountOutcome =
  | CommitCountWorkflowOutcome
  | { readonly ok: false; readonly reason: string; readonly counted: number; readonly blanks: readonly CountBlank[] };

/**
 * `confirmed` is the blank list the person saw. It is worked out again here, under the session lock: a different list changes nothing.
 * A refused commit THROWS so that the zeros roll back with it.
 */
export async function saveAllCount(
  tx: Tx,
  actor: Actor,
  input: { readonly sessionId: string; readonly confirmed: readonly string[] },
): Promise<SaveAllCountOutcome> {
  await countSessionsRepo.lockCountSession(tx, actor.orgId, input.sessionId);
  const session = await countSessionsRepo.getCountSession(tx, actor.orgId, input.sessionId);
  if (!session) return { ok: false, reason: `count session ${input.sessionId} does not exist` };
  await authorize(tx, actor, 'commit_count', { storeId: session.storeId });
  if (session.expired) return refuseExpired(tx, actor.orgId, session.id);
  if (!isWritable(session.status)) return { ok: false, reason: `count session ${input.sessionId} is ${session.status} — nothing to save` };

  const { counted, blanks } = await blanksOf(tx, session.id, session.locations.map((l) => l.id));
  const confirmed = new Set(input.confirmed);
  if (confirmed.size !== blanks.length || blanks.some((b) => !confirmed.has(b.key))) {
    return { ok: false, reason: 'The list of blank items changed. Check it again.', counted, blanks };
  }
  if (counted + blanks.length === 0) return { ok: false, reason: 'Nothing was counted. Type a number, or cancel the count.' };

  for (const b of blanks) {
    await countSessionsRepo.upsertCountLine(tx, {
      sessionId: session.id,
      itemId: b.itemId,
      locationId: b.locationId,
      countedQuantity: quantity('0'),
      countedBy: actor.personId,
    });
  }
  if (session.status === 'open') await countSessionsRepo.setCountSessionStatus(tx, session.id, 'counting');
  if (blanks.length > 0) {
    await auditLogRepo.append(tx, actor.orgId, {
      actorPersonId: actor.personId,
      action: 'stock.count_zeros_saved',
      storeId: session.storeId,
      entityId: session.id,
      before: null,
      after: { zeros: blanks.map((b) => `${b.name} (${b.room})`), count: blanks.length },
      source: 'web',
    });
  }

  const result = await commitCount(tx, actor, { sessionId: session.id });
  if (!result.ok) throw refuse(`saveAllCount: ${result.reason}`, result.reason);
  return result;
}

// -------------------------------------------------------------------------------------------
// Advance — counting → reviewing. Same gate as opening: this is a supervisory checkpoint.
// -------------------------------------------------------------------------------------------

export type AdvanceCountSessionOutcome = { readonly ok: true } | { readonly ok: false; readonly reason: string };

export async function advanceCountSession(
  tx: Tx,
  actor: Actor,
  input: { readonly sessionId: string; readonly to: 'reviewing' },
): Promise<AdvanceCountSessionOutcome> {
  const session = await countSessionsRepo.getCountSession(tx, actor.orgId, input.sessionId);
  if (!session) return { ok: false, reason: `count session ${input.sessionId} does not exist` };

  await authorize(tx, actor, 'open_count_session', { storeId: session.storeId });
  if (session.expired) return refuseExpired(tx, actor.orgId, session.id);

  if (session.status !== 'counting') {
    return {
      ok: false,
      reason: `count session ${input.sessionId} is ${session.status}, not counting — count at least one line first`,
    };
  }

  await countSessionsRepo.setCountSessionStatus(tx, input.sessionId, input.to);
  return { ok: true };
}

// -------------------------------------------------------------------------------------------
// Commit — calls straight into the tested engine, then writes the audit trail back onto the lines.
// -------------------------------------------------------------------------------------------

export type CommitCountWorkflowOutcome =
  | {
      readonly ok: true;
      readonly lines: readonly VarianceLine[];
      readonly shortEntryId: string | null;
      readonly longEntryId: string | null;
    }
  | { readonly ok: false; readonly reason: string };

export async function commitCount(
  tx: Tx,
  actor: Actor,
  input: { readonly sessionId: string },
): Promise<CommitCountWorkflowOutcome> {
  await countSessionsRepo.lockCountSession(tx, actor.orgId, input.sessionId);
  const session = await countSessionsRepo.getCountSession(tx, actor.orgId, input.sessionId);
  if (!session) return { ok: false, reason: `count session ${input.sessionId} does not exist` };

  await authorize(tx, actor, 'commit_count', { storeId: session.storeId });
  if (session.expired) return refuseExpired(tx, actor.orgId, session.id);

  if (session.status !== 'counting' && session.status !== 'reviewing') {
    return { ok: false, reason: `count session ${input.sessionId} is ${session.status} — nothing to commit` };
  }

  const locationIds = session.locations.map((l) => l.id);
  const [lines, expected] = await Promise.all([
    countSessionsRepo.listCountLines(tx, input.sessionId),
    countSessionsRepo.expectedItemsAt(tx, locationIds),
  ]);

  // ⭐ Invariant 4 — every item with stock in a frozen room must have a line, or the close names
  // them. An item silently absent is indistinguishable from an item counted at zero.
  const countedKeys = new Set(lines.map((l) => `${l.itemId}:${l.locationId}`));
  const missing = expected.filter((e) => !countedKeys.has(`${e.itemId}:${e.locationId}`));
  if (missing.length > 0) {
    return {
      ok: false,
      reason:
        `${missing.length} item(s) with stock in a frozen room were never counted — ` +
        missing.map((m) => `${m.itemCode} in ${m.locationName}`).join(', '),
    };
  }

  const countLineInputs: CountLineInput[] = [];
  for (const line of lines) {
    const inventoryAccount = INVENTORY_ACCOUNT_BY_ITEM_KIND[line.itemKind];
    if (!inventoryAccount) {
      return {
        ok: false,
        reason: `item ${line.itemCode} (kind "${line.itemKind}") has no inventory account in COA-ALIGNMENT §4.1`,
      };
    }
    countLineInputs.push({
      itemId: line.itemId,
      locationId: line.locationId,
      countedQuantity: quantity(line.countedQuantity),
      inventoryAccount,
      itemName: line.itemName,
    });
  }

  const now = new Date();

  // ⭐ DEF-142 (2026-09-03). Every counted line's room is, by construction (`recordCount` only
  // accepts a session's own rooms), one of THIS session's frozen rooms — and the engine writes its
  // variance movement into exactly that room. Until migration 0123 the freeze trigger refused
  // that write too, so a real single-room count could never commit; the engine's own tests hid it
  // by freezing a different room than they counted. The trigger now exempts precisely one shape —
  // a `count_adjustment` from the session that holds the room — so the engine is called FIRST,
  // with nothing written yet, and a business refusal (counted long with no cost basis, an uncounted
  // item) is handed back as `{ ok: false }` while the session stays exactly as it was.
  const result = await commitCountSession(tx, {
    orgId: actor.orgId,
    storeId: session.storeId,
    sessionId: input.sessionId,
    countedOn: session.countedOn,
    lines: countLineInputs,
    committedBy: actor.personId,
    isOpeningCount: false,
  });
  if (!result.ok) return result;

  const lineIdByKey = new Map(lines.map((l) => [`${l.itemId}:${l.locationId}`, l.id]));
  for (const varianceLine of result.lines) {
    const lineId = lineIdByKey.get(`${varianceLine.itemId}:${varianceLine.locationId}`);
    if (!lineId) continue; // ⛔ Cannot happen — every variance line came from a `lines` row above.
    await countSessionsRepo.setCountLineResult(tx, lineId, {
      expectedQuantity: varianceLine.expected,
      variance: varianceLine.variance,
      movementId: varianceLine.movementId,
    });
  }

  await countSessionsRepo.markCountCommitted(tx, input.sessionId, {
    committedAt: now,
    // ⚠️ The column is singular; the engine posts up to TWO entries by design (short and long are
    // never netted — see count-sessions.ts). The short entry is stored; the long one is real and
    // returned to the caller but has no column of its own. Documented, not fixed — see the task doc.
    journalEntryId: result.shortEntryId ?? result.longEntryId,
    closedBy: actor.personId,
    closedAt: now,
  });

  return { ok: true, lines: result.lines, shortEntryId: result.shortEntryId, longEntryId: result.longEntryId };
}

// -------------------------------------------------------------------------------------------
// Cancel — releases the freeze, posts nothing. Same gate as commit: ending a count is supervisory.
// -------------------------------------------------------------------------------------------

export type CancelCountSessionOutcome = { readonly ok: true } | { readonly ok: false; readonly reason: string };

export async function cancelCountSession(
  tx: Tx,
  actor: Actor,
  input: { readonly sessionId: string },
): Promise<CancelCountSessionOutcome> {
  await countSessionsRepo.lockCountSession(tx, actor.orgId, input.sessionId);
  const session = await countSessionsRepo.getCountSession(tx, actor.orgId, input.sessionId);
  if (!session) return { ok: false, reason: `count session ${input.sessionId} does not exist` };

  await authorize(tx, actor, 'commit_count', { storeId: session.storeId });

  if (session.status === 'closed' || session.status === 'cancelled') {
    return { ok: false, reason: `count session ${input.sessionId} is already ${session.status}` };
  }

  const now = new Date();
  await countSessionsRepo.markCountCancelled(tx, input.sessionId, { closedBy: actor.personId, closedAt: now });
  return { ok: true };
}

// -------------------------------------------------------------------------------------------
// The pure predicate — for a UI badge only. The trigger is the real enforcement (migration 0068).
// -------------------------------------------------------------------------------------------

export interface FreezingSessionLike {
  readonly status: unknown;
  /** Past its time limit by the DATABASE clock (the repo evaluates it). */
  readonly expired?: boolean;
  readonly locationIds: unknown;
}

/**
 * ⭐ Fails CLOSED to `false` on anything malformed — a null/unknown status, a missing or
 * non-array location list — and NEVER throws (spec invariant 2). This mirrors, at the TypeScript
 * level, the same fail-safe direction `stock_movements_check_not_frozen_trg` takes in SQL: a
 * malformed row must never freeze a room with no way to clear it.
 */
export function isFrozenBySessions(rows: readonly FreezingSessionLike[], locationId: string): boolean {
  const freezing = new Set<string>(FREEZING_STATUSES);
  for (const row of rows) {
    if (typeof row.status !== 'string' || !freezing.has(row.status)) continue;
    if (row.expired === true) continue;
    if (!Array.isArray(row.locationIds)) continue;
    if (row.locationIds.includes(locationId)) return true;
  }
  return false;
}
