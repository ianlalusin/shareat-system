/**
 * T-681 S3+S4 - v1's "Request Change" and its ApprovalQueue (spec: C:\shareat\681-spec.md R5-R7).
 *
 * A server (capability `request_pos_refill`) ASKS for a guest-count or a package change; it writes a PENDING row and nothing else. A cashier (capability `record_sale`) APPROVES or REJECTS. One pending request
 * per kind per table (a partial unique index holds it; the sentence below is the friendly front of it). Approving a guest-count change goes through `correctHeads` (S2: both counts set, the package follows
 * the heads under the usual rules); approving a package change goes through `swapPackage` (order.ts: the old line cancelled, discounts carried, priced at the moment of approval). Every step is audited with who and when.
 * Authorize FIRST, then R1 (store switched on), then the rule. A refusal is a plain sentence; a thrown refusal rolls the whole decision back, so a failed approval leaves the request pending and the table as it was.
 */
import { authorize, can, type Actor } from '@shareat/auth';
import { posChangeRequestRepo, posV2Repo, RefusalError, type Tx } from '@shareat/db';
import { refuse, gone } from '../shared/refusal';
import { loadStoreMenuWithVersions } from '../menu/load-store-menu';
import { correctHeads, droppedLine, isUniqueViolation, lockOpenSession, missingRequiredChoice, removedLine, swapPackage } from './order';
import { audit, billedHeads, loadLiveLines, requireContext, uuidInput, wholeNumber } from './shared';
import { postSaleApprover } from './tender-correction';

/** v1's five fixed reasons: ONE copy, in the client-safe leaf the Request Change sheet also reads. */
import { CHANGE_REASON_LABELS, type ChangeReasonKey } from './rules-leaf';
export { CHANGE_REASON_LABELS, type ChangeReasonKey };
export type ChangeKind = 'heads' | 'package';

const NOTE_MAX = 200;
const PENDING_INDEX = 'pos_change_requests_one_pending_unique';
const KIND_WORD: Record<ChangeKind, string> = { heads: 'guest-count', package: 'package' };
/** Audit M3: the table's billed heads moved after the request was made (another change was approved, a count was corrected), so the old ask no longer describes the table. */
export const STALE_REQUEST = 'This table was changed after the request — ask again.';
export const alreadyPendingSentence = (kind: ChangeKind): string => `A ${KIND_WORD[kind]} change is already waiting for the cashier on this table.`;

export interface RequestChangeInput {
  storeId: string;
  sessionId: string;
  kind: ChangeKind;
  /** kind 'heads': the new guest count. */
  heads?: number;
  /** kind 'package': the package variant to move to. */
  variantId?: string;
  reasonKey: string;
  reasonNote?: string;
}

function checkReason(reasonKey: unknown, reasonNote: unknown): { reasonKey: ChangeReasonKey; reasonNote: string | null } {
  if (typeof reasonKey !== 'string' || !Object.prototype.hasOwnProperty.call(CHANGE_REASON_LABELS, reasonKey)) throw refuse('pos: bad change reason', 'Choose a reason.');
  const note = typeof reasonNote === 'string' ? reasonNote.trim().replace(/\s+/g, ' ') : '';
  if (note.length > NOTE_MAX) throw refuse('pos: change note too long', `The note can be up to ${NOTE_MAX} characters.`);
  if (reasonKey === 'other' && note === '') throw refuse('pos: change reason other needs a note', 'Write a short note for "Other".');
  return { reasonKey: reasonKey as ChangeReasonKey, reasonNote: note === '' ? null : note };
}

/** The packages a server may ask for: orderable at this store NOW (the daypart window of this moment), with their price. Needs `request_pos_refill` at the store. */
export async function listChangePackages(tx: Tx, actor: Actor, input: { storeId: string }): Promise<{ variantId: string; name: string; amount: string | null; bundleHeads: number | null }[]> {
  await authorize(tx, actor, 'request_pos_refill', { storeId: input.storeId });
  const asOf = await loadStoreMenuWithVersions(tx, actor.orgId, input.storeId, new Date());
  const out: { variantId: string; name: string; amount: string | null; bundleHeads: number | null }[] = [];
  for (const i of asOf.menu.menu.items) {
    if (i.itemType !== 'package' || i.stationId === null) continue;
    for (const v of i.variants) {
      const offer = v.channels.store;
      if (!offer.orderable) continue;
      out.push({ variantId: v.id, name: `${i.name}${v.label ? ` - ${v.label}` : ''}`, amount: offer.amount === null ? null : String(offer.amount), bundleHeads: offer.bundleHeads !== null && offer.bundleHeads > 1 ? offer.bundleHeads : null });
    }
  }
  return out;
}

export async function requestChange(tx: Tx, actor: Actor, input: RequestChangeInput): Promise<{ wrote: boolean; requestId: string }> {
  await authorize(tx, actor, 'request_pos_refill', { storeId: input.storeId });
  await requireContext(tx, actor, input.storeId, null, true);
  if (input.kind !== 'heads' && input.kind !== 'package') throw refuse('pos: bad change kind', 'Choose guest count or package.');
  const reason = checkReason(input.reasonKey, input.reasonNote);
  const session = await lockOpenSession(tx, actor.orgId, input.storeId, uuidInput(input.sessionId, 'The table id'));
  if (session.mode !== 'dine_in') throw refuse('pos: change on take-out', 'Only a dine-in table can have its guests or package changed.');
  if (session.headsServer === null) throw refuse('pos: change before count', 'Count the guests first. A change can be asked once the table has been counted.');
  const live = await loadLiveLines(tx, actor.orgId, input.storeId, session.id);
  const pkg = live.filter((l) => l.kind === 'package');
  if (pkg.length === 0) throw refuse('pos: change without package', 'This table has no package.');
  const pending = await posChangeRequestRepo.listPendingOfSession(tx, actor.orgId, input.storeId, session.id);
  if (pending.some((p) => p.kind === input.kind)) throw refuse('pos: change already pending', alreadyPendingSentence(input.kind));

  let requestedHeads: number | null = null;
  let requestedVariantId: string | null = null;
  const before = billedHeads(session.headsCashier, session.headsServer);
  if (input.kind === 'heads') {
    requestedHeads = wholeNumber(input.heads, { what: 'The number of guests', min: 1, max: 200 });
    if (requestedHeads === before) throw refuse('pos: change heads same', `This table already has ${before} guests.`);
  } else {
    requestedVariantId = uuidInput(input.variantId, 'The package');
    const asOf = await loadStoreMenuWithVersions(tx, actor.orgId, input.storeId, new Date());
    const item = asOf.menu.menu.items.find((i) => i.itemType === 'package' && i.variants.some((v) => v.id === requestedVariantId));
    const variant = item?.variants.find((v) => v.id === requestedVariantId);
    const offer = variant?.channels.store;
    if (!item || !variant || !offer || !offer.orderable) throw refuse('pos: change package not on sale', 'That package is not on sale at this store right now.');
    // Audit L9: a package that needs a choice (a flavour group with a minimum) the table's package never made is refused NOW, in words, not when the cashier taps Approve.
    const group = missingRequiredChoice(variant, pkg.flatMap((l) => l.optionValueIds ?? []));
    if (group !== null) throw refuse('pos: change package needs a choice', `${item.name} needs a ${group} choice that this table has not made. Choose another package, or void the table and seat it again.`);
    const held = new Set(pkg.map((l) => l.menuItemVariantId));
    if (held.size === 1 && held.has(requestedVariantId)) throw refuse('pos: change package same', 'This table is already on that package.');
  }
  let row;
  try {
    row = await posChangeRequestRepo.insertRequest(tx, { orgId: actor.orgId, storeId: input.storeId, sessionId: session.id, kind: input.kind, requestedHeads, requestedVariantId, reasonKey: reason.reasonKey, reasonNote: reason.reasonNote, requestedBy: actor.personId, headsAtRequest: before });
  } catch (err) {
    if (isUniqueViolation(err, PENDING_INDEX)) throw refuse('pos: change already pending (race)', alreadyPendingSentence(input.kind));
    throw err;
  }
  await audit(tx, actor, 'pos.change_requested', {
    storeId: input.storeId, entityId: row.id, pairingId: null, at: new Date(),
    after: { sessionId: session.id, kind: input.kind, currentHeads: before, requestedHeads, currentPackage: pkg[0]!.name, requestedVariantId, reason: reason.reasonKey, note: reason.reasonNote },
  });
  await posV2Repo.bumpStateVersion(tx, actor.orgId, input.storeId);
  return { wrote: true, requestId: row.id };
}

const MANAGER_NOTE = 'The package was already served. A manager approves a lower guest count.';
const DISCOUNTS_STAY_NOTE = 'Discounts on the package stay. If the guest who left had one, remove it.';
const OWN_REQUEST = 'You asked for this change. Another cashier or a manager approves it.';
/** T-798: whoever asked does not also approve, unless they may approve corrections at the store. */
const approvingOwn = async (tx: Tx, actor: Actor, storeId: string, requestedBy: string): Promise<boolean> =>
  requestedBy === actor.personId && !(await can(tx, actor, 'approve_pos_correction', { storeId }));

const headsCorrection = (storeId: string, req: { sessionId: string; requestedHeads: number | null; reasonKey: ChangeReasonKey; reasonNote: string | null }) => ({
  storeId,
  pairingId: null,
  sessionId: req.sessionId,
  heads: req.requestedHeads!,
  reason: `Server request: ${CHANGE_REASON_LABELS[req.reasonKey]}${req.reasonNote ? ` - ${req.reasonNote}` : ''}`.slice(0, 200),
});

export interface DecideChangeInput {
  storeId: string;
  requestId: string;
  decision: 'approve' | 'reject';
  /** T-800: a manager's passcode, for a lower guest count after the package was served. */
  approval?: { pin: string };
}

/**
 * The cashier decides. A replay of the same decision is a no-op; the opposite decision on a settled request is refused. Approving needs the table open; rejecting works on any table (it changes nothing but the request).
 * Needs `record_sale` at the store, so a server cannot approve their own request.
 */
export async function decideChange(tx: Tx, actor: Actor, input: DecideChangeInput): Promise<{ wrote: boolean }> {
  await authorize(tx, actor, 'record_sale', { storeId: input.storeId });
  await requireContext(tx, actor, input.storeId, null, true);
  if (input.decision !== 'approve' && input.decision !== 'reject') throw refuse('pos: bad change decision', 'Approve or reject.');
  const req = await posChangeRequestRepo.getRequestForUpdate(tx, actor.orgId, input.storeId, uuidInput(input.requestId, 'The request'));
  if (!req) throw gone('pos: change request not found', 'request');
  const wanted = input.decision === 'approve' ? 'approved' : 'rejected';
  if (req.status !== 'pending') {
    if (req.status === wanted) return { wrote: false };
    throw refuse('pos: change already decided', `That request was already ${req.status}.`);
  }
  const at = new Date();
  if (input.decision === 'reject') {
    await posChangeRequestRepo.decideRequest(tx, actor.orgId, input.storeId, req.id, 'rejected', actor.personId);
    await audit(tx, actor, 'pos.change_rejected', { storeId: input.storeId, entityId: req.id, pairingId: null, at, before: { status: 'pending', sessionId: req.sessionId, kind: req.kind }, after: { status: 'rejected', decidedBy: actor.personId } });
    await posV2Repo.bumpStateVersion(tx, actor.orgId, input.storeId);
    return { wrote: true };
  }

  if (await approvingOwn(tx, actor, input.storeId, req.requestedBy)) throw refuse('pos: own change request', OWN_REQUEST);
  const session = await lockOpenSession(tx, actor.orgId, input.storeId, req.sessionId);
  if (billedHeads(session.headsCashier, session.headsServer) !== req.headsAtRequest) throw refuse('pos: change request stale', STALE_REQUEST);
  let applied: Record<string, unknown>;
  if (req.kind === 'heads') {
    const before = { headsCashier: session.headsCashier, headsServer: session.headsServer, billed: billedHeads(session.headsCashier, session.headsServer) };
    let approvedBy: string | undefined;
    await correctHeads(tx, actor, headsCorrection(input.storeId, req), { approveLower: async () => (approvedBy = await postSaleApprover(tx, actor, input.storeId, input.approval?.pin)) });
    applied = { kind: 'heads', before, afterBilled: req.requestedHeads, ...(approvedBy ? { approvedBy } : {}) };
  } else {
    const r = await swapPackage(tx, actor, { storeId: input.storeId, pairingId: null }, session, req.requestedVariantId!, at);
    await audit(tx, actor, 'pos.package_change_approved', {
      storeId: input.storeId, entityId: session.id, pairingId: null, at,
      before: { lineIds: r.cancelledLineIds, name: r.fromName },
      after: { lineIds: r.newLineIds, name: r.toName, heads: r.heads, discountsCarried: r.carried, discountsDropped: r.dropped, requestId: req.id, approvedBy: actor.personId },
    });
    applied = { kind: 'package', from: r.fromName, to: r.toName, heads: r.heads, discountsCarried: r.carried, discountsDropped: r.dropped };
  }
  await posChangeRequestRepo.decideRequest(tx, actor.orgId, input.storeId, req.id, 'approved', actor.personId);
  await audit(tx, actor, 'pos.change_approved', {
    storeId: input.storeId, entityId: req.id, pairingId: null, at,
    before: { status: 'pending', sessionId: req.sessionId, requestedBy: req.requestedBy, reason: req.reasonKey },
    after: { status: 'approved', decidedBy: actor.personId, ...applied },
  });
  await posV2Repo.bumpStateVersion(tx, actor.orgId, input.storeId);
  return { wrote: true };
}

class PreviewRollback extends Error {}

/**
 * What approving this request would do, shown in the cashier's confirm box BEFORE she taps Yes (audit H1): a refusal sentence (`blocked`), or the plain lines of what would be dropped (`notes`).
 * It runs the real approval inside a savepoint and rolls it back, so the preview can never disagree with the approval. Writes nothing. Needs `record_sale`.
 * T-800: `needsManager` = a lower count after serving that the signed-in person may not approve alone. No passcode is asked for or tried here.
 */
export async function previewChange(tx: Tx, actor: Actor, input: { storeId: string; requestId: string }): Promise<{ blocked: string | null; notes: string[]; needsManager: boolean }> {
  await authorize(tx, actor, 'record_sale', { storeId: input.storeId });
  const req = await posChangeRequestRepo.getRequest(tx, actor.orgId, input.storeId, uuidInput(input.requestId, 'The request'));
  if (!req) throw gone('pos: change request not found', 'request');
  if (req.status !== 'pending') return { blocked: `That request was already ${req.status}.`, notes: [], needsManager: false };
  if (await approvingOwn(tx, actor, input.storeId, req.requestedBy)) return { blocked: OWN_REQUEST, notes: [], needsManager: false };
  let result: { blocked: string | null; notes: string[]; needsManager: boolean } = { blocked: null, notes: [], needsManager: false };
  try {
    await tx.transaction(async (sp) => {
      try {
        const session = await lockOpenSession(sp, actor.orgId, input.storeId, req.sessionId);
        if (billedHeads(session.headsCashier, session.headsServer) !== req.headsAtRequest) throw refuse('pos: change request stale', STALE_REQUEST);
        if (req.kind === 'package') {
          const r = await swapPackage(sp, actor, { storeId: input.storeId, pairingId: null }, session, req.requestedVariantId!, new Date());
          result = { blocked: null, notes: r.dropped.map(droppedLine), needsManager: false };
        } else {
          const discounts = async () => (await loadLiveLines(sp, actor.orgId, input.storeId, req.sessionId)).flatMap((l) => l.discounts.map((d) => ({ ...d, onPackage: l.kind === 'package' })));
          const before = await discounts();
          let afterServing = false;
          let needsManager = false;
          await correctHeads(sp, actor, headsCorrection(input.storeId, req), {
            approveLower: async () => {
              afterServing = true;
              needsManager = !(await can(sp, actor, 'approve_pos_correction', { storeId: input.storeId }));
              return actor.personId;
            },
          });
          const after = await discounts();
          const kept = new Set(after.map((d) => d.id));
          const gone = new Map<string, number>();
          for (const d of before) if (!kept.has(d.id)) gone.set(d.kind, (gone.get(d.kind) ?? 0) + d.qty);
          const served = afterServing ? [MANAGER_NOTE, ...(after.some((d) => d.onPackage) ? [DISCOUNTS_STAY_NOTE] : [])] : [];
          result = { blocked: null, notes: [...served, ...[...gone].map(([kind, qty]) => removedLine({ kind, qty }))], needsManager };
        }
      } catch (err) {
        if (!(err instanceof RefusalError)) throw err;
        result = { blocked: err.userMessage, notes: [], needsManager: false };
      }
      throw new PreviewRollback();
    });
  } catch (err) {
    if (!(err instanceof PreviewRollback)) throw err;
  }
  return result;
}

/** The pending requests of the store (cashier list), oldest first. Needs `record_sale`; a server sees only which kinds are pending on which table (`listPendingChangeKinds`). One query for the list, one for the package names. */
export async function listPendingChangeRequests(tx: Tx, actor: Actor, input: { storeId: string }) {
  await authorize(tx, actor, 'record_sale', { storeId: input.storeId });
  const rows = await posChangeRequestRepo.listPendingOfStore(tx, actor.orgId, input.storeId);
  // v1's queue shows old -> new: a package request names the package the table is on now.
  const current = await posChangeRequestRepo.currentPackageNames(tx, actor.orgId, input.storeId, [...new Set(rows.filter((r) => r.kind === 'package').map((r) => r.sessionId))]);
  return rows.map((r) => ({
    id: r.id,
    sessionId: r.sessionId,
    kind: r.kind,
    requestedHeads: r.requestedHeads,
    requestedPackageName: r.requestedPackageName,
    currentPackageName: current.get(r.sessionId) ?? null,
    reasonKey: r.reasonKey,
    reasonLabel: CHANGE_REASON_LABELS[r.reasonKey],
    reasonNote: r.reasonNote,
    requestedByName: r.requestedByName,
    requestedAt: r.requestedAt.toISOString(),
    standNumber: r.standNumber,
    standName: r.standName,
    billedHeads: billedHeads(r.headsCashier, r.headsServer),
  }));
}

/** The servers' badges: which kind of change waits on which open table. Needs `request_pos_refill` or `record_sale`. */
export async function listPendingChangeKinds(tx: Tx, actor: Actor, input: { storeId: string }): Promise<{ sessionId: string; kind: ChangeKind }[]> {
  if (!(await can(tx, actor, 'request_pos_refill', { storeId: input.storeId }))) await authorize(tx, actor, 'record_sale', { storeId: input.storeId });
  return posChangeRequestRepo.listPendingKindsOfStore(tx, actor.orgId, input.storeId);
}
