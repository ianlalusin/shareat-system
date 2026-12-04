'use server';

/**
 * Server actions for the usage/wastage screen — T-168 / DEF-135.
 *
 * Thin adapters: parse `FormData`, call the domain, redirect with a message. ⭐ The actor comes
 * from the session, never the form (T-138) — authorization is `saveUsageDraft`/`postUsage`/
 * `voidUsage`/`deleteUsageDraft`'s own first statement, not repeated here. Every mutation runs
 * under the org's RLS principal (`withOrgPrincipal`), the same way the trade-orders and
 * commissary-catalogue actions do.
 *
 * ⭐ Two return shapes have to be handled here, not one: `postUsage`/`voidUsage`/`saveUsageDraft`/
 * `deleteUsageDraft` can either THROW (an `authorize()` denial, or a DB trigger — the reserved
 * room, the freeze, the immutable/terminal guards) or return `{ ok: false, reason }` (an ordinary
 * business refusal). Both have to redirect with a readable `?error=`, and — critically — neither
 * redirect call may sit INSIDE the `try` block, because `redirect()` itself throws, and a redirect
 * thrown inside its own `try` would be caught and re-reported as a garbled error.
 */
import { redirectWithFlash } from '@/lib/flash';
import { inventoryNav } from '../nav';

const nav = (fd: FormData) => inventoryNav(fd, ['all', 'draft', 'posted', 'void'], { date: true });
import { revalidatePath } from 'next/cache';
import { assertFieldRules, deleteUsageDraft, postUsage, replenishAfterUsage, saveUsageDraft, voidPosUsagePull, voidUsage } from '@shareat/domain';
import { INVENTORY_POS_VOID_RULES, INVENTORY_USAGE_VOID_RULES } from '@shareat/domain/field-rules';
import { posMappingRepo } from '@shareat/db';
import { toBusinessDate } from '@shareat/core/datetime';
import { withOrgPrincipal } from './lib';
import { requireActor } from '../../../lib/session';
import { peso } from '../../../lib/format';
import { errorMessage as sharedErrorMessage } from '@/lib/constraint-messages';
import { isPresentable } from '../../../lib/error-shape';
import { verifyAdminApproval } from '@shareat/auth';
import { loadDestructiveTarget, recordApproval } from '@/lib/destructive';

function str(fd: FormData, key: string): string {
  const v = fd.get(key);
  return typeof v === 'string' ? v.trim() : '';
}

/** Repeated fields — one per dynamic line row. Parallel arrays, in document order. */
function strs(fd: FormData, key: string): string[] {
  return fd.getAll(key).map((v) => (typeof v === 'string' ? v.trim() : ''));
}

/** A presentable error (authorize denials among them) already carries its own sentence and wins
 *  first. Otherwise, maps the handful of known refusals (T-168's DB triggers) onto a sentence a
 *  floor worker or manager can act on; anything else falls back to the raw message with its
 *  prefix trimmed. */
function errorMessage(err: unknown): string {
  if (isPresentable(err)) return sharedErrorMessage(err);
  const raw = err instanceof Error ? err.message : String(err);

  if (/is a parking spot/.test(raw)) {
    return 'The Receiving room is a parking spot for new deliveries — it cannot be a usage source.';
  }
  if (/storage room; only an operating room/.test(raw)) {
    return 'That room is a storage room — usage can only be recorded from an operating room (kitchen, bar, display case).';
  }
  if (/is inactive and cannot be a usage source/.test(raw)) {
    return 'That room is inactive and cannot be a usage source.';
  }
  if (/a posted usage record is immutable/.test(raw)) {
    return 'That record has already been posted — void it and record a new one, rather than editing it.';
  }
  if (/a voided usage record is terminal/.test(raw)) {
    return 'That record has already been voided and cannot be posted again — record a new one.';
  }
  // ⚠️ Frozen-room, short-stock ("only … is on hand") and closed-period refusals were listed
  // here purely to strip their prefix. The shared fallback does precisely that, so all three
  // fall through to it now — same sentence, one implementation (T-255).
  return sharedErrorMessage(err);
}

export async function saveUsageDraftAction(fd: FormData): Promise<void> {
  const actor = await requireActor('/inventory/usage');
  const storeId = str(fd, 'storeId');
  const kind = str(fd, 'kind') === 'wastage' ? ('wastage' as const) : ('usage' as const);
  const locationId = str(fd, 'locationId');
  const usedOn = str(fd, 'usedOn');
  const reasonCode = str(fd, 'reasonCode') || null;
  const departmentId = str(fd, 'departmentId') || null;

  const itemIds = strs(fd, 'itemId');
  const quantities = strs(fd, 'quantity');
  // A row whose item was never picked is an empty row, not an error — skipped. A row WITH an item
  // and no quantity is a real mistake, and the domain says so.
  const lines = itemIds
    .map((itemId, i) => ({ itemId, quantity: quantities[i] ?? '' }))
    .filter((l) => l.itemId && l.quantity);

  let result: Awaited<ReturnType<typeof saveUsageDraft>> | undefined;
  try {
    result = await withOrgPrincipal(actor.orgId, (tx) =>
      saveUsageDraft(tx, actor, { orgId: actor.orgId, storeId, locationId, kind, usedOn, reasonCode, departmentId, lines }),
    );
  } catch (err) {
    return await redirectWithFlash('/inventory/usage', nav(fd), { error: errorMessage(err) });
  }
  if (!result.ok) {
    return await redirectWithFlash('/inventory/usage', nav(fd), { error: result.reason });
  }

  revalidatePath('/inventory/usage');
  return await redirectWithFlash(`/inventory/usage/${result.recordId}`, {}, { ok: 'Draft saved. Nothing has posted — post is the step that moves stock and hits the books.' });
}

export async function postUsageAction(fd: FormData): Promise<void> {
  const actor = await requireActor('/inventory/usage');
  const recordId = str(fd, 'recordId');
  // T-401 S6: a line outside the tolerance band posts only with a reason. Blank = none given. A refusal keeps what was typed.
  const reason = str(fd, 'reason');

  let result: Awaited<ReturnType<typeof postUsage>> | undefined;
  try {
    result = await withOrgPrincipal(actor.orgId, (tx) => postUsage(tx, actor, { recordId, ...(reason ? { verifyOutOfTolerance: { reason } } : {}) }));
  } catch (err) {
    return await redirectWithFlash(`/inventory/usage/${recordId}`, {}, { error: errorMessage(err), keep: { reason } });
  }
  if (!result.ok) {
    return await redirectWithFlash(`/inventory/usage/${recordId}`, {}, { error: result.reason, keep: { reason } });
  }

  // ⭐ T-223 / DEF-186 — THE low-stock auto-order's only caller, and the reason it must be here.
  //
  // `replenishAfterUsage` opens its OWN transaction and never throws, precisely so a cook can record
  // what they used when the ordering subsystem is down. That only works if it runs AFTER the usage
  // transaction has committed — and the layer that can do that is the layer that opened it, which is
  // this action. `postUsage` and `postUsageRecord` are both handed a `tx` they do not own, which is
  // why neither could ever have been the caller (auto-order.ts's own header).
  //
  // ⛔ It went unwired from T-175 until 2026-09-06: built, tested, and invoked by nothing, so the
  // auto-order had never run once in production. DEF-186.
  const replenish = await replenishAfterUsage({
    orgId: actor.orgId,
    branchStoreId: result.storeId,
    orderedOn: toBusinessDate(),
    createdBy: actor.personId,
    // ⚠️ Scoped to what this post touched, never a whole-store sweep on every usage record.
    itemIds: result.itemIds,
  });

  revalidatePath('/inventory/usage');
  revalidatePath(`/inventory/usage/${recordId}`);
  if (replenish.orderId) revalidatePath('/inventory/low-stock');

  // ⛔ **The failure is reported, never swallowed — that IS the defect this task closes.** The post
  // is already committed and stands either way, so this is a clause on the success message and not
  // an error banner: an error over a successful post teaches people to ignore banners.
  const posted = `Posted at FIFO cost ${peso(result.totalCost)} — journal ${result.entryIds.join(', ')}.`;
  const replenishNote = replenish.failed
    ? ` ⚠️ The low-stock auto-order did not run: ${replenish.failed}. Your post is unaffected; add any reorder lines by hand.`
    : replenish.appended.length > 0
      ? ` Low stock: ${replenish.appended.length} line(s) added to the open commissary order.`
      : '';
  return await redirectWithFlash(`/inventory/usage/${recordId}`, {}, { stamp: 'POSTED', ok: posted + replenishNote });
}

export async function deleteUsageDraftAction(fd: FormData): Promise<void> {
  const actor = await requireActor('/inventory/usage');
  const recordId = str(fd, 'recordId');
  const storeId = str(fd, 'storeId');

  let result: Awaited<ReturnType<typeof deleteUsageDraft>> | undefined;
  try {
    // T-418 (Ian, row 348): an unposted draft needs NO admin PIN. The form's `storeId` is navigation only; the domain gate decides.
    result = await withOrgPrincipal(actor.orgId, async (tx) => deleteUsageDraft(tx, actor, { recordId }));
  } catch (err) {
    return await redirectWithFlash(`/inventory/usage/${recordId}`, {}, { error: errorMessage(err) });
  }
  if (!result.ok) {
    return await redirectWithFlash(`/inventory/usage/${recordId}`, {}, { error: result.reason });
  }

  revalidatePath('/inventory/usage');
  return await redirectWithFlash('/inventory/usage', nav(fd), { ok: 'Draft deleted.' });
}

export async function voidUsageAction(fd: FormData): Promise<void> {
  const actor = await requireActor('/inventory/usage');
  const recordId = str(fd, 'recordId');
  const reason = str(fd, 'reason');

  let result: Awaited<ReturnType<typeof voidUsage>> | undefined;
  try {
    // T-412 Tier P: an administrator's PIN, verified on the server against the RECORD's store.
    const target = await loadDestructiveTarget(actor, 'stock_usage_record', recordId, ['void_usage_record']);
    assertFieldRules(INVENTORY_USAGE_VOID_RULES, fd);
    const approval = await verifyAdminApproval(null, { actor, storeId: target.storeId, pin: str(fd, 'adminPin'), capability: 'void_usage_record' });
    result = await withOrgPrincipal(actor.orgId, async (tx) => {
      const voided = await voidUsage(tx, actor, { recordId, reason });
      if (voided.ok) await recordApproval(tx, actor, approval, { capability: 'void_usage_record', entityType: 'stock_usage_record', entityId: recordId, storeId: target.storeId });
      return voided;
    });
  } catch (err) {
    return await redirectWithFlash(`/inventory/usage/${recordId}`, {}, { error: errorMessage(err) });
  }
  if (!result.ok) {
    return await redirectWithFlash(`/inventory/usage/${recordId}`, {}, { error: result.reason });
  }

  revalidatePath('/inventory/usage');
  revalidatePath(`/inventory/usage/${recordId}`);
  return await redirectWithFlash(`/inventory/usage/${recordId}`, {}, { stamp: 'VOID', ok: result.reversalEntryIds.length > 0
        ? `Voided. Stock and the FIFO layers are restored, and the entry is reversed — journal ${result.reversalEntryIds.join(', ')}.`
        : 'Voided. Stock and the FIFO layers are restored.' });
}

/**
 * T-550 (Ian, 8 Nov): the Void for a posted usage record a live POS pull made, moved here from the retired pull page. The whole pull is
 * voided (every record it made is reversed). Same capability, reason rule and approval record as the old `voidPullAction`. The pull is
 * found from the RECORD on the server, never from a posted field.
 */
export async function voidPullUsageAction(fd: FormData): Promise<void> {
  const actor = await requireActor('/inventory/usage');
  const recordId = str(fd, 'recordId');
  const reason = str(fd, 'reason');

  let count = 0;
  try {
    const live = await withOrgPrincipal(actor.orgId, (tx) => posMappingRepo.livePullForUsageRecord(tx, recordId));
    if (!live) throw new Error('This usage record did not come from a live POS pull, so there is no pull to void.');
    // T-412 Tier P: an administrator's PIN, verified on the server against the PULL's store.
    const target = await loadDestructiveTarget(actor, 'pos_usage_pull', live.pullId, ['void_usage_record']);
    assertFieldRules(INVENTORY_POS_VOID_RULES, fd);
    const approval = await verifyAdminApproval(null, { actor, storeId: target.storeId, pin: str(fd, 'adminPin'), capability: 'void_usage_record' });
    const result = await withOrgPrincipal(actor.orgId, async (tx) => {
      const r = await voidPosUsagePull(tx, actor, { pullId: live.pullId, reason });
      await recordApproval(tx, actor, approval, { capability: 'void_usage_record', entityType: 'pos_usage_pull', entityId: live.pullId, storeId: target.storeId });
      return r;
    });
    count = result.reversedRecordCount;
  } catch (err) {
    return await redirectWithFlash(`/inventory/usage/${recordId}`, {}, { error: errorMessage(err) });
  }

  revalidatePath('/inventory/usage');
  revalidatePath(`/inventory/usage/${recordId}`);
  return await redirectWithFlash(`/inventory/usage/${recordId}`, {}, { stamp: 'VOID', ok: `Pull voided — ${count} usage record(s) reversed. The day can be pulled again.` });
}
