/**
 * The 31 December conversion — a guided, verified switch. T-134.
 * `docs/tasks/134-cutover-wizard.md`.
 *
 * ⭐ **It is a CONVERSION, not an onboarding wizard**, and it runs twice: a November rehearsal
 * against a restored database, then the real thing.
 *
 * ⛔ **No rehearsal flag exists anywhere.** ADR-007 provides the isolation; a flag is a marker a
 * code path can forget to set, and a forgotten one produces a rehearsal attestation
 * indistinguishable from a real one.
 *
 * ⛔ **A 3900 residual HALTS.** There is no plug account and no code path that creates one.
 * Auto-plugging to suspense is the majority behaviour in the field — Xero's *"Ask My Accountant"*,
 * Odoo's balancing line, GnuCash's `Imbalance-` — and it is **scale-driven**: those vendors serve
 * millions of self-serve tenants who cannot get a human's attention for every mismatch. One
 * company, one cutover, Ian personally available: none of that constraint applies.
 *
 * ⭐ But borrow the useful half. C3 shows a **running residual the whole time you are entering** —
 * that is the early warning the plug account actually buys, without the escape hatch. *An
 * imbalance found on the tenth supplier is a typo; the same imbalance found after the last one is
 * an investigation.*
 */
import { auditLogRepo, cutoverRepo, type Tx } from '@shareat/db';
import { authorize, type Actor } from '@shareat/auth';
import { CUTOVER_STEPS, gatesBefore, stepDef, type StepDef } from './steps';
import { parseFourDecimalCost } from '../commissary/catalogue';
import { parseQuantityInput } from '../shared/quantity-input';
import { compareQuantity, ZERO_QUANTITY } from '../stock/quantity';
import { isZero, money } from '@shareat/core/money';
import { humanDate, refuse } from '../shared/refusal';
import { assertFieldRules } from '../shared/field-rules-assert';
import { CUTOVER_COUNT_RULES } from '../field-rules/cutover';
import { capAuditText } from '../shared/audit-text';
import { toBusinessDate } from '@shareat/core/datetime';
import { openingTieOut, tieOutDetail } from './tie-out';

export * from './steps';
export * from './opening';
export * from './tie-out';
export * from './opening-assets';
export * from './opening-stock';
export * from './store-opening';

export interface StepState {
  def: StepDef;
  storeId: string | null;
  done: boolean;
  completion: 'verified' | 'attested' | 'performed' | null;
  completedBy: string | null;
  completedAt: Date | null;
  /** ⚠️ Rendered beside an attestation so it never reads like a verified tick. */
  machineVerifiable: boolean;
  /** Null when nothing blocks it. Otherwise the reason, phrased as what to go and do. */
  blockedBy: string | null;
  /** Why this check does not currently hold — the guide half, not just a red mark. */
  detail: string | null;
}

export interface CutoverProgress {
  steps: StepState[];
  doneCount: number;
  totalCount: number;
  byPhase: Record<string, { done: number; total: number }>;
  /** ⭐ Visible throughout C3, not revealed at C4. */
  openingResidual: string;
  trialBalanceDrift: string;
}

/**
 * Where the conversion stands, derived on every read.
 *
 * ⚠️ **Blocked steps show as BLOCKED with the reason** — *"B1 waits on A1"* tells you what to go
 * and do. Hidden steps do not.
 */
export async function cutoverProgress(
  tx: Tx,
  orgId: string,
  storeIds: string[],
): Promise<CutoverProgress> {
  const recorded = await cutoverRepo.recordedSteps(tx, orgId);
  const key = (code: string, storeId: string | null) => `${code}:${storeId ?? ''}`;
  const byKey = new Map(recorded.map((r) => [key(r.stepCode, r.storeId), r]));

  const residual = await cutoverRepo.openingEquityResidual(tx, orgId);
  const drift = await cutoverRepo.trialBalanceDrift(tx, orgId);

  const steps: StepState[] = [];
  for (const def of CUTOVER_STEPS) {
    const targets: (string | null)[] = def.perStore ? storeIds : [null];
    for (const storeId of targets) {
      const row = byKey.get(key(def.code, storeId));
      let done = Boolean(row);
      let detail: string | null = null;

      // ⭐ A verified step is decided by the QUERY, never by the row. A recorded row cannot make a
      // failing check pass — that is invariant 1, and the whole difference from a checklist.
      if (def.kind === 'verified' && !def.cannotVerifyHere) {
        const check = await evaluate(tx, orgId, def.code, storeId);
        done = check.holds;
        detail = check.detail;
      }

      steps.push({
        def,
        storeId,
        done,
        completion: row?.completion ?? null,
        completedBy: row?.completedBy ?? null,
        completedAt: row?.completedAt ?? null,
        machineVerifiable: def.kind === 'verified' && !def.cannotVerifyHere,
        blockedBy: null,
        detail,
      });
    }
  }

  // Gates, resolved after every step's own state is known.
  //
  // ⭐ **A blocked step is never done, even when its own check passes.** That is not bookkeeping
  // tidiness — it is the whole reason the gates exist. C4 asks whether 3900 nets to zero, and on an
  // EMPTY ledger it trivially does: nothing has been entered, so nothing is unbalanced. A vacuous
  // pass is exactly the false green the gate is there to prevent, and it is the same shape as
  // ADR-009's inversion, where counting before the backlog was cleared produced a confident wrong
  // number rather than an error.
  for (const s of steps) {
    for (const gate of gatesBefore(s.def.code)) {
      const prerequisites = steps.filter((x) => x.def.code === gate.after);
      const unmet = prerequisites.filter((x) => !x.done);
      if (unmet.length > 0) {
        s.blockedBy = `Waiting for "${prerequisites[0]?.def.title ?? gate.after}". ${gate.because}`;
        s.done = false;
        break;
      }
    }
  }

  const byPhase: Record<string, { done: number; total: number }> = {};
  for (const s of steps) {
    const p = (byPhase[s.def.phase] ??= { done: 0, total: 0 });
    p.total += 1;
    if (s.done) p.done += 1;
  }

  return {
    steps,
    doneCount: steps.filter((s) => s.done).length,
    totalCount: steps.length,
    byPhase,
    openingResidual: residual,
    trialBalanceDrift: drift,
  };
}

/** The six ✅ checks, each a query over real state. */
async function evaluate(
  tx: Tx,
  orgId: string,
  code: string,
  storeId: string | null,
): Promise<{ holds: boolean; detail: string | null }> {
  if (code === 'B3') {
    if (!storeId) return { holds: false, detail: 'This step is per store.' };
    const missing = await cutoverRepo.itemsWithoutCount(tx, orgId, storeId);
    return missing.length === 0
      ? { holds: true, detail: null }
      : {
          holds: false,
          detail:
            `${missing.length} active item(s) have no counted quantity here — ` +
            `${missing.slice(0, 3).map((m) => m.name).join(', ')}${missing.length > 3 ? '…' : ''}. ` +
            'Enter an explicit zero if that is the answer.',
        };
  }
  if (code === 'C4') {
    const residual = await cutoverRepo.openingEquityResidual(tx, orgId);
    // T-371 C4: re-minted and tested in centavos, never as a float — a malformed residual throws instead of reading as balanced.
    if (!isZero(money(residual))) {
      return { holds: false, detail: `The opening difference is ₱${residual}. This halts: there is no plug account.` };
    }
    // T-390 R9: "and every register ties" — the tie-out is a query, so a recorded C4 row can never make it pass.
    const tie = await openingTieOut(tx, orgId);
    return tie.holds ? { holds: true, detail: null } : { holds: false, detail: tieOutDetail(tie.lines) };
  }
  return { holds: false, detail: null };
}

/**
 * ✍️ *"I state that this is done."*
 *
 * ⚠️ Records a named person and a timestamp, and the step renders as **not machine-verifiable**.
 * That honesty is the point: a green tick identical to a verified one would be a lie.
 */
export async function attestStep(
  tx: Tx,
  actor: Actor,
  input: { stepCode: string; storeId?: string | null; note?: string | null },
): Promise<void> {
  const run = async (trx: Tx) => {
    const def = stepDef(input.stepCode);
    if (!def) throw new Error(`attestStep: ${input.stepCode} is not a cutover step.`);

    // T-390 R8: only the purge itself writes C2 (as `performed`, inside its own transaction). A hand-ticked C2 would open the gate.
    if (def.code === 'C2') {
      throw refuse('attestStep: C2 is recorded by the purge itself.', 'The purge records this itself when it runs.');
    }

    // ⛔ A verified step cannot be ticked by hand. Invariant 1, enforced rather than described.
    if (def.kind === 'verified' && !def.cannotVerifyHere) {
      throw new Error(
        `attestStep: ${def.code} is a verified step — a query decides it, and it cannot be ticked ` +
          'by hand. Fix the thing it is checking.',
      );
    }
    if (def.perStore && !input.storeId) {
      throw new Error(`attestStep: ${def.code} is per store, and a single tick would hide a store nobody visited.`);
    }
    const storeId = def.perStore ? input.storeId! : null;
    await authorize(trx, actor, 'run_cutover', storeId ? { storeId } : {});

    await cutoverRepo.recordStep(trx, {
      orgId: actor.orgId,
      storeId,
      stepCode: def.code,
      completion: 'attested',
      note: input.note?.trim() || null,
      completedBy: actor.personId,
    });
    // T-402 S3 (C4): org-scoped; a per-store step carries its store in `after`. Same transaction, after the step's own write.
    await auditLogRepo.append(trx, actor.orgId, {
      actorPersonId: actor.personId,
      action: 'cutover.step_completed',
      storeId: null,
      entityId: actor.orgId,
      before: null,
      after: { stepCode: def.code, completion: 'attested', ...(storeId ? { storeId } : {}), note: capAuditText(input.note?.trim() || null) },
      source: 'web',
    });
  };
  return run(tx);
}

/**
 * Enter, or correct, a counted quantity. Zero is a real answer and must be entered on purpose.
 *
 * T-390 R1: the count belongs to a room; no room means the store's default room. R2: a cost needs a source. R8/R13: refused once the
 * opening is posted, after taking the shared opening lock.
 */
export async function recordOpeningCount(
  tx: Tx,
  actor: Actor,
  input: {
    storeId: string;
    locationId?: string | null;
    itemId: string;
    quantity: string;
    unitCost?: string | null;
    costSource?: string | null;
    costEvidence?: string | null;
    note?: string | null;
  },
): Promise<void> {
  const run = async (trx: Tx) => {
    await authorize(trx, actor, 'run_cutover', { storeId: input.storeId });
    // T-440 S9 (ii): the screen's own rules, only once the gate has passed.
    assertFieldRules(CUTOVER_COUNT_RULES, { quantity: input.quantity, unitCost: input.unitCost });
    // Lock order: shared org lock, then the (store, item) lock, then row writes (see repo lockOpeningItem).
    await cutoverRepo.lockOpeningShared(trx, actor.orgId);
    await cutoverRepo.lockOpeningItem(trx, input.storeId, input.itemId);
    const opened = await cutoverRepo.openingPosted(trx, actor.orgId);
    if (opened.posted) {
      throw refuse(
        'recordOpeningCount: a posted opening_balance entry exists.',
        `The books were opened on ${opened.entryDate}. A correction is now a reversal or an ordinary stock document.`,
      );
    }
    await assertCountUnlocked(trx, actor.orgId, input.storeId);
    const quantity = parseQuantityInput(input.quantity, 'recordOpeningCount: the quantity', 'The count');
    if (compareQuantity(quantity, ZERO_QUANTITY) < 0) throw refuse('recordOpeningCount: a count cannot be negative.', 'A count cannot be negative.');
    const unitCost =
      // T-371 R13: unit_cost is nullable, so a blank cost is null, never a guessed zero.
      input.unitCost != null && input.unitCost.trim() !== ''
        ? parseFourDecimalCost(input.unitCost, 'recordOpeningCount: the unit cost', 'The cost per unit')
        : null;
    const costSource = input.costSource?.trim() || null;
    if (unitCost !== null && costSource === null) {
      throw refuse(
        'recordOpeningCount: a cost needs a source.',
        'A cost needs a source (where it came from), for example "typed".',
      );
    }
    let locationId: string;
    if (input.locationId) {
      const room = await cutoverRepo.roomOf(trx, actor.orgId, input.locationId);
      if (!room || room.storeId !== input.storeId) {
        throw refuse('recordOpeningCount: the room is not a room of this store.', 'That room does not belong to this store.');
      }
      if (room.status !== 'active') {
        throw refuse('recordOpeningCount: the room is not active.', 'That room is not active, so it cannot be counted.');
      }
      locationId = input.locationId;
    } else {
      const def = await cutoverRepo.defaultRoomId(trx, actor.orgId, input.storeId);
      if (!def) {
        throw refuse(
          'recordOpeningCount: the store has no default room.',
          'This store has no default room, so choose the room this count belongs to.',
        );
      }
      locationId = def;
    }
    await cutoverRepo.upsertOpeningCount(trx, {
      orgId: actor.orgId,
      storeId: input.storeId,
      locationId,
      itemId: input.itemId,
      quantity,
      unitCost,
      costSource: unitCost === null ? null : costSource,
      costEvidence: unitCost === null ? null : input.costEvidence?.trim() || null,
      note: input.note?.trim() || null,
      countedBy: actor.personId,
    });
  };
  return run(tx);
}

async function assertCountUnlocked(tx: Tx, orgId: string, storeId: string): Promise<void> {
  const lock = await cutoverRepo.openingCountLock(tx, orgId, storeId);
  if (lock) {
    throw refuse(
      'opening count: the count is locked.',
      `${lock.byName} locked this count on ${humanDate(toBusinessDate(lock.at))}. Unlock it to change a number.`,
    );
  }
}

async function assertNotOpened(tx: Tx, orgId: string): Promise<void> {
  const opened = await cutoverRepo.openingPosted(tx, orgId);
  if (opened.posted) {
    throw refuse(
      'opening count: a posted opening_balance entry exists.',
      `The books were opened on ${opened.entryDate}. A correction is now a reversal or an ordinary stock document.`,
    );
  }
}

/**
 * T-783: one row of the screen as the person leaves it. A blank quantity deletes the draft line. The cost is only touched when
 * the person changed its box (`costChanged`): a blank then clears the cost and its source.
 */
export async function saveOpeningBox(
  tx: Tx,
  actor: Actor,
  input: { storeId: string; locationId: string; itemId: string; quantity: string; unitCost: string; costChanged: boolean },
): Promise<{ unitCost: string | null }> {
  await authorize(tx, actor, 'run_cutover', { storeId: input.storeId });
  const unitCost = input.costChanged ? input.unitCost.trim() : '';
  if (input.quantity.trim() === '') {
    if (unitCost !== '') {
      throw refuse('saveOpeningBox: a cost with no quantity.', 'Type the quantity too. A cost with no quantity is not saved.');
    }
    await cutoverRepo.lockOpeningShared(tx, actor.orgId);
    await cutoverRepo.lockOpeningItem(tx, input.storeId, input.itemId);
    await assertNotOpened(tx, actor.orgId);
    await assertCountUnlocked(tx, actor.orgId, input.storeId);
    const room = await cutoverRepo.roomOf(tx, actor.orgId, input.locationId);
    if (!room || room.storeId !== input.storeId) {
      throw refuse('saveOpeningBox: the room is not a room of this store.', 'That room does not belong to this store.');
    }
    await cutoverRepo.deleteOpeningCount(tx, actor.orgId, input.storeId, input.locationId, input.itemId);
    if (input.costChanged) await cutoverRepo.clearOpeningCost(tx, actor.orgId, input.storeId, input.itemId);
    return { unitCost: null };
  }
  await recordOpeningCount(tx, actor, {
    storeId: input.storeId,
    locationId: input.locationId,
    itemId: input.itemId,
    quantity: input.quantity,
    unitCost: unitCost || null,
    costSource: unitCost ? 'typed' : null,
  });
  if (input.costChanged && unitCost === '') await cutoverRepo.clearOpeningCost(tx, actor.orgId, input.storeId, input.itemId);
  return { unitCost: await cutoverRepo.openingCountCost(tx, actor.orgId, input.storeId, input.locationId, input.itemId) };
}

export interface OpeningBlank {
  /** The item id. */
  readonly key: string;
  readonly name: string;
}

async function openingBlankList(tx: Tx, orgId: string, storeId: string): Promise<{ counted: number; blanks: OpeningBlank[] }> {
  const missing = await cutoverRepo.itemsWithoutCount(tx, orgId, storeId);
  return { counted: await cutoverRepo.countedItemCount(tx, orgId, storeId), blanks: missing.map((m) => ({ key: m.itemId, name: m.name })) };
}

/** What the Save all dialog shows: the items blank in EVERY room of the store. */
export async function openingBlanks(tx: Tx, actor: Actor, input: { storeId: string }): Promise<{ counted: number; blanks: OpeningBlank[] }> {
  await authorize(tx, actor, 'run_cutover', { storeId: input.storeId });
  return openingBlankList(tx, actor.orgId, input.storeId);
}

export type LockOpeningOutcome =
  | { readonly ok: true; readonly zeros: number }
  | { readonly ok: false; readonly reason: string; readonly counted: number; readonly blanks: readonly OpeningBlank[] };

/**
 * T-783 Save all: items blank in every room become 0 in the default room, then the store's count is locked (a `performed` B3 row,
 * which never makes B3 pass by itself: B3 stays a query). The EXCLUSIVE opening lock keeps every writer out until this commits.
 */
export async function lockOpeningCount(
  tx: Tx,
  actor: Actor,
  input: { storeId: string; confirmed: readonly string[] },
): Promise<LockOpeningOutcome> {
  await authorize(tx, actor, 'run_cutover', { storeId: input.storeId });
  await cutoverRepo.lockOpeningExclusive(tx, actor.orgId);
  await assertNotOpened(tx, actor.orgId);
  await assertCountUnlocked(tx, actor.orgId, input.storeId);
  const { counted, blanks } = await openingBlankList(tx, actor.orgId, input.storeId);
  const confirmed = new Set(input.confirmed);
  if (confirmed.size !== blanks.length || blanks.some((b) => !confirmed.has(b.key))) {
    return { ok: false, reason: 'The list of blank items changed. Check it again.', counted, blanks };
  }
  if (blanks.length > 0) {
    const room = await cutoverRepo.defaultRoomId(tx, actor.orgId, input.storeId);
    if (!room) throw refuse('lockOpeningCount: the store has no default room.', 'This store has no default room, so the blank items cannot be saved as 0.');
    for (const b of blanks) {
      await cutoverRepo.upsertOpeningCount(tx, {
        orgId: actor.orgId,
        storeId: input.storeId,
        locationId: room,
        itemId: b.key,
        quantity: parseQuantityInput('0', 'lockOpeningCount: the zero', 'The count'),
        unitCost: null,
        costSource: null,
        costEvidence: null,
        note: null,
        countedBy: actor.personId,
      });
    }
  }
  await cutoverRepo.recordStep(tx, {
    orgId: actor.orgId,
    storeId: input.storeId,
    stepCode: 'B3',
    completion: 'performed',
    note: null,
    completedBy: actor.personId,
  });
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'cutover.count_locked',
    storeId: null,
    entityId: actor.orgId,
    before: null,
    after: { store: input.storeId, zeros: blanks.map((b) => b.name), zeroCount: blanks.length },
    source: 'web',
  });
  return { ok: true, zeros: blanks.length };
}

/** Same right as locking, and only until the books are opened. */
export async function unlockOpeningCount(tx: Tx, actor: Actor, input: { storeId: string }): Promise<void> {
  await authorize(tx, actor, 'run_cutover', { storeId: input.storeId });
  await cutoverRepo.lockOpeningExclusive(tx, actor.orgId);
  await assertNotOpened(tx, actor.orgId);
  if (!(await cutoverRepo.deleteOpeningCountLock(tx, actor.orgId, input.storeId))) {
    throw refuse('unlockOpeningCount: the count is not locked.', 'This count is not locked.');
  }
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'cutover.count_unlocked',
    storeId: null,
    entityId: actor.orgId,
    before: { store: input.storeId },
    after: null,
    source: 'web',
  });
}

export interface OpeningGaps {
  /** Counted, but nobody can value it. */
  countsWithoutCost: { itemId: string; name: string; storeId: string }[];
  /** ⛔ The same money entered twice — a lump opening balance AND a re-entered pre-cutover doc. */
  doubleCounted: { partyType: string; partyId: string }[];
  residual: string;
}

/**
 * ⭐ **What is still needed — computed, never a static list.**
 *
 * *This is the difference between a checklist and a guide.* A checklist says "enter opening AR". A
 * guide says "14 suppliers still have no opening figure — here they are."
 *
 * ⚠️ Audited figures are shown as a REFERENCE, never as a default. A pre-filled figure gets
 * accepted without being checked, and the whole point of the count is that someone checks.
 */
export async function openingGaps(
  tx: Tx,
  orgId: string,
  conversionDate: string,
): Promise<OpeningGaps> {
  return {
    countsWithoutCost: await cutoverRepo.countsWithoutCost(tx, orgId),
    doubleCounted: await cutoverRepo.partiesWithOpeningAndPreCutoverDocs(tx, orgId, conversionDate),
    residual: await cutoverRepo.openingEquityResidual(tx, orgId),
  };
}
