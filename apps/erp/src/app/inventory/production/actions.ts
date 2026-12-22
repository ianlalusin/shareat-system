'use server';

/**
 * Server actions for the production screen — T-176.
 *
 * Thin adapters: parse `FormData`, call the domain, redirect with a message — same shape as
 * `inventory/usage/actions.ts`. The actor comes from the session, never the form.
 */
import { redirectWithFlash } from '@/lib/flash';
import { inventoryNav } from '../nav';

// The kind strip (slice / cook / convert) rides in a hidden field too, so a refused Save stays on the kind the person was on.
const nav = (fd: FormData) => {
  const kind = fd.get('kind');
  return { ...inventoryNav(fd, ['all', 'draft', 'posted', 'void']), ...(kind === 'slice' || kind === 'cook' || kind === 'convert' ? { kind } : {}) };
};
import { revalidatePath } from 'next/cache';
import {
  assertFieldRules,
  createProductionDraft,
  confirmSlicing,
  editPostedProduction,
  postProduction,
  unconfirmSlicing,
  updateSliceDraft,
  voidProduction,
} from '@shareat/domain';
import { productionRepo } from '@shareat/db';
import { pgMessageOf } from '@shareat/db/pg-error';
import { INVENTORY_PRODUCTION_RULES, INVENTORY_PRODUCTION_VOID_RULES } from '@shareat/domain/field-rules';
import { authorize, can } from '@shareat/auth';
import { withOrgPrincipal } from './lib';
import { requireActor } from '../../../lib/session';
import { errorMessage as sharedErrorMessage } from '@/lib/constraint-messages';
import { isPresentable } from '../../../lib/error-shape';
import { verifyAdminApproval } from '@shareat/auth';
import { loadDestructiveTarget, recordApproval } from '@/lib/destructive';

function str(fd: FormData, key: string): string {
  const v = fd.get(key);
  return typeof v === 'string' ? v.trim() : '';
}
function strs(fd: FormData, key: string): string[] {
  return fd.getAll(key).map((v) => (typeof v === 'string' ? v.trim() : ''));
}

/** Maps the handful of known refusals onto a sentence a floor worker or manager can act on —
 *  same convention as `inventory/usage/actions.ts`'s `errorMessage`. */
function errorMessage(err: unknown): string {
  if (isPresentable(err)) return sharedErrorMessage(err);
  const raw = pgMessageOf(err);
  if (/live slicer payment/.test(raw)) return raw;
  // ⚠️ A frozen-room or closed-period refusal was listed here purely to strip its prefix. The
  // shared fallback does precisely that, so both fall through to it now — same sentence, one
  // implementation (T-255).
  return sharedErrorMessage(err);
}

function parseLines(fd: FormData, prefix: 'input' | 'output'): { itemId: string; quantity: string; unit: string; isPaid?: boolean }[] {
  const itemIds = strs(fd, `${prefix}ItemId`);
  const quantities = strs(fd, `${prefix}Quantity`);
  const units = strs(fd, `${prefix}Unit`);
  // T-635: an output line may be marked unpaid ("no"); every row sends its choice, so the lists line up. A form that sends none leaves every line paid.
  const paid = strs(fd, `${prefix}Paid`);
  return itemIds
    .map((itemId, i) => ({ itemId, quantity: quantities[i] ?? '', unit: units[i] ?? '', ...(paid[i] === 'no' ? { isPaid: false } : {}) }))
    .filter((l) => l.itemId && l.quantity && l.unit);
}

export async function saveProductionDraftAction(fd: FormData): Promise<void> {
  const actor = await requireActor('/inventory/production');
  const storeId = str(fd, 'storeId');
  const locationId = str(fd, 'locationId');
  const kind = str(fd, 'kind');
  const producedOn = str(fd, 'producedOn');
  // T-371 R6: a blank labour cost is passed on blank; the domain applies the column's default. Never `|| '0'`.
  const labourCost = str(fd, 'labourCost');
  const recipeId = str(fd, 'recipeId');
  let inputs = parseLines(fd, 'input');
  let outputs = parseLines(fd, 'output');

  if (kind !== 'slice' && kind !== 'cook' && kind !== 'convert') {
    return await redirectWithFlash('/inventory/production', nav(fd), { error: `unknown kind "${kind}"` });
  }

  let result: Awaited<ReturnType<typeof createProductionDraft>> | undefined;
  try {
    result = await withOrgPrincipal(actor.orgId, async (tx) => {
      // T-440 S9 (iii): the field check runs only for a caller `createProductionDraft`'s first authorize() would let in
      // ('record_stock_movement' at this store); anyone else is refused by that gate before any field sentence.
      if (await can(tx, actor, 'record_stock_movement', { storeId })) assertFieldRules(INVENTORY_PRODUCTION_RULES, fd);
      if (kind === 'cook') {
        // T-409 R4: the cook form is a recipe and a quantity made. Ingredients are never read from the form; the output item
        // and unit come from the recipe unless sent (the domain refuses an item that is not the recipe's).
        inputs = [];
        // T-409 R-B: authorize BEFORE the recipe and item lookups, so an unauthorized caller reads nothing.
        await authorize(tx, actor, 'record_stock_movement', { storeId });
        const quantityMade = str(fd, 'outputQuantity');
        const recipe = recipeId ? await productionRepo.getRecipe(tx, actor.orgId, recipeId) : undefined;
        const outputItemId = str(fd, 'outputItemId') || recipe?.outputItemId || '';
        const item = outputItemId ? await productionRepo.getItemForProduction(tx, actor.orgId, outputItemId) : undefined;
        const outputUnit = str(fd, 'outputUnit') || item?.baseUnit || '';
        outputs = outputItemId && quantityMade ? [{ itemId: outputItemId, quantity: quantityMade, unit: outputUnit }] : [];
      }
      return createProductionDraft(tx, actor, {
        orgId: actor.orgId, storeId, locationId, kind, recipeId: recipeId || null, producedOn, labourCost, inputs, outputs,
        performedByPersonId: kind === 'slice' ? str(fd, 'performedByPersonId') || null : null,
      });
    });
  } catch (err) {
    return await redirectWithFlash('/inventory/production', nav(fd), { error: errorMessage(err) });
  }
  if (!result.ok) return await redirectWithFlash('/inventory/production', nav(fd), { error: result.reason });

  revalidatePath('/inventory/production');
  return await redirectWithFlash(`/inventory/production/${result.recordId}`, {}, { ok: `Draft saved. Nothing has posted — post is the step that moves stock and hits the books.${result.labourNote ? ` Labour is ₱0.00: ${result.labourNote}` : ''}` });
}

export async function postProductionAction(fd: FormData): Promise<void> {
  const actor = await requireActor('/inventory/production');
  const recordId = str(fd, 'recordId');

  let result: Awaited<ReturnType<typeof postProduction>> | undefined;
  try {
    result = await withOrgPrincipal(actor.orgId, (tx) => postProduction(tx, actor, { recordId }));
  } catch (err) {
    return await redirectWithFlash(`/inventory/production/${recordId}`, {}, { error: errorMessage(err) });
  }
  if (!result.ok) return await redirectWithFlash(`/inventory/production/${recordId}`, {}, { error: result.reason });

  revalidatePath('/inventory/production');
  revalidatePath(`/inventory/production/${recordId}`);
  const warn = result.warnings.length > 0 ? ` Warnings: ${result.warnings.join('; ')}.` : '';
  return await redirectWithFlash(`/inventory/production/${recordId}`, {}, { stamp: 'POSTED', ok: `Posted${result.journalEntryId ? ` — journal ${result.journalEntryId}` : ' (a convert posts no journal entry)'}.${warn}` });
}

export async function editPostedProductionAction(fd: FormData): Promise<void> {
  const actor = await requireActor('/inventory/production');
  const recordId = str(fd, 'recordId');
  const labourCost = str(fd, 'labourCost') || undefined;
  const inputs = parseLines(fd, 'input');
  const outputs = parseLines(fd, 'output');

  let result: Awaited<ReturnType<typeof editPostedProduction>> | undefined;
  try {
    result = await withOrgPrincipal(actor.orgId, (tx) =>
      editPostedProduction(tx, actor, { recordId, inputs, outputs, labourCost }),
    );
  } catch (err) {
    return await redirectWithFlash(`/inventory/production/${recordId}`, {}, { error: errorMessage(err) });
  }
  if (!result.ok) return await redirectWithFlash(`/inventory/production/${recordId}`, {}, { error: result.reason });

  revalidatePath('/inventory/production');
  revalidatePath(`/inventory/production/${recordId}`);
  return await redirectWithFlash(`/inventory/production/${recordId}`, {}, { ok: `Edited — now revision ${result.revision}.` });
}

/** T-635: the draft's slicer and which output lines are paid (a checkbox per output line, `paidLineId`). */
export async function updateSliceDraftAction(fd: FormData): Promise<void> {
  const actor = await requireActor('/inventory/production');
  const recordId = str(fd, 'recordId');
  let result: Awaited<ReturnType<typeof updateSliceDraft>> | undefined;
  try {
    result = await withOrgPrincipal(actor.orgId, (tx) =>
      updateSliceDraft(tx, actor, { recordId, performedByPersonId: str(fd, 'performedByPersonId') || null, paidLineIds: strs(fd, 'paidLineId').filter(Boolean) }),
    );
  } catch (err) {
    return await redirectWithFlash(`/inventory/production/${recordId}`, {}, { error: errorMessage(err) });
  }
  if (!result.ok) return await redirectWithFlash(`/inventory/production/${recordId}`, {}, { error: result.reason });
  revalidatePath(`/inventory/production/${recordId}`);
  return await redirectWithFlash(`/inventory/production/${recordId}`, {}, { ok: 'Saved. The slicer and the paid lines are updated.' });
}

/** T-635: another staff member checks the slicing and confirms it, so it counts for the slicer's pay. */
export async function confirmSlicingAction(fd: FormData): Promise<void> {
  const actor = await requireActor('/inventory/production');
  const recordId = str(fd, 'recordId');
  let result: Awaited<ReturnType<typeof confirmSlicing>> | undefined;
  try {
    result = await withOrgPrincipal(actor.orgId, (tx) => confirmSlicing(tx, actor, { recordId }));
  } catch (err) {
    return await redirectWithFlash(`/inventory/production/${recordId}`, {}, { error: errorMessage(err) });
  }
  if (!result.ok) return await redirectWithFlash(`/inventory/production/${recordId}`, {}, { error: result.reason });
  revalidatePath(`/inventory/production/${recordId}`);
  return await redirectWithFlash(`/inventory/production/${recordId}`, {}, { ok: 'Confirmed. The next pay run will pay the slicer for this.' });
}

export async function unconfirmSlicingAction(fd: FormData): Promise<void> {
  const actor = await requireActor('/inventory/production');
  const recordId = str(fd, 'recordId');
  let result: Awaited<ReturnType<typeof unconfirmSlicing>> | undefined;
  try {
    result = await withOrgPrincipal(actor.orgId, (tx) => unconfirmSlicing(tx, actor, { recordId }));
  } catch (err) {
    return await redirectWithFlash(`/inventory/production/${recordId}`, {}, { error: errorMessage(err) });
  }
  if (!result.ok) return await redirectWithFlash(`/inventory/production/${recordId}`, {}, { error: result.reason });
  revalidatePath(`/inventory/production/${recordId}`);
  return await redirectWithFlash(`/inventory/production/${recordId}`, {}, { ok: 'Confirmation taken back. It will not be paid until it is confirmed again.' });
}

export async function voidProductionAction(fd: FormData): Promise<void> {
  const actor = await requireActor('/inventory/production');
  const recordId = str(fd, 'recordId');
  const reason = str(fd, 'reason');

  let result: Awaited<ReturnType<typeof voidProduction>> | undefined;
  try {
    // T-412 Tier P: an administrator's PIN, verified on the server against the RECORD's store.
    const target = await loadDestructiveTarget(actor, 'production_record', recordId, ['void_production']);
    assertFieldRules(INVENTORY_PRODUCTION_VOID_RULES, fd);
    const approval = await verifyAdminApproval(null, { actor, storeId: target.storeId, pin: str(fd, 'adminPin'), capability: 'void_production' });
    result = await withOrgPrincipal(actor.orgId, async (tx) => {
      const voided = await voidProduction(tx, actor, { recordId, reason });
      // `{ ok: false }` is a refusal the domain reports without throwing: nothing changed, so nothing is approved.
      if (voided.ok) await recordApproval(tx, actor, approval, { capability: 'void_production', entityType: 'production_record', entityId: recordId, storeId: target.storeId });
      return voided;
    });
  } catch (err) {
    return await redirectWithFlash(`/inventory/production/${recordId}`, {}, { error: errorMessage(err) });
  }
  if (!result.ok) return await redirectWithFlash(`/inventory/production/${recordId}`, {}, { error: result.reason });

  revalidatePath('/inventory/production');
  revalidatePath(`/inventory/production/${recordId}`);
  return await redirectWithFlash(`/inventory/production/${recordId}`, {}, { stamp: 'VOID', ok: result.ledgerGap
      ? `Voided. Stock is restored. ⚠️ The ledger entry could not be reversed and the gap is reported: ${result.ledgerGapReason}`
      : 'Voided. Stock is restored and the entry is reversed.' });
}
