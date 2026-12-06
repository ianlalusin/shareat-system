'use server';

/**
 * Server actions for the item master. T-145 / T-148 / T-149.
 *
 * ⛔ The gates live in the services, not here. In particular `approve_item` is super-admin only,
 * and these actions do not check that — `authorize()` does, so a missing check here cannot become
 * a missing check anywhere.
 *
 * ⭐ DEF-130 (2026-09-03): the three T-149 flags are read from the form now. Until then
 * `createItemAction` never passed them, both columns default to `false`, and there was no edit
 * screen — so every item made through the app was sold to nobody, and a wholesale order on it was
 * refused by `createTradeOrder`'s own gate. The per-store override actions below are the "Lipa
 * makes it, another branch buys it" half of the same task.
 */
import {
  approveItemRequest,
  changeItemBaseUnit,
  clearStoreSellability,
  createItem,
  dismissDuplicatePair,
  mergeItems,
  normaliseItemName,
  openItemRequestSentence,
  renameItem,
  rejectItemRequest,
  requestItem,
  addItemAlias,
  removeItemAlias,
  setItemExpenseCategory,
  setItemPricing,
  computeBranchPrice,
  setItemStatus,
  setItemVariantOf,
  setStoreSellability,
  suggestItemCode,
  undoDuplicateDismissal,
  updateItem,
  assertFieldRules,
  type ItemCodeSuggestion,
} from '@shareat/domain';
import { ITEMS_PRICING_RULES, ITEMS_REJECT_RULES, ITEMS_RENAME_RULES, ITEMS_REQUEST_RULES } from '@shareat/domain/field-rules';
import { AuthorizationError, can } from '@shareat/auth';
import { itemsRepo, type BaseUnit, type ItemKind } from '@shareat/db';
import { withOrgPrincipal } from './lib';
import { requireActor } from '../../lib/session';
import { redirectWithFlash } from '@/lib/flash';
import { keepTyping } from '@/lib/keep-typing';
import { ITEM_ALIAS, ITEM_CATEGORY, ITEM_FLAGS, ITEM_PRICING, ITEM_RENAME, ITEM_STORE_SELLABILITY, ITEM_UNIT, ITEM_VARIANT } from './typed-forms';
import { errorMessage as sharedErrorMessage, resolveConstraintName } from '@/lib/constraint-messages';
import { isPresentable } from '../../lib/error-shape';
import { loadDestructiveTarget, retypeRefusalError } from '@/lib/destructive';
import { retypeMatches } from '@/lib/retype';

function str(fd: FormData, key: string): string {
  const v = fd.get(key);
  return typeof v === 'string' ? v.trim() : '';
}

/** A checkbox: present means ticked, absent means not. Never "unknown". */
function flag(fd: FormData, key: string): boolean {
  const v = fd.get(key);
  return v === 'on' || v === 'true';
}

/**
 * A tri-state select: `yes` / `no` / anything else meaning *"no opinion — follow the org"*.
 * ⚠️ The distinction between `false` and `null` is the whole point of `store_item_sellability`
 * (T-149): `false` freezes today's default into a copy that stops tracking it.
 */
function tri(fd: FormData, key: string): boolean | null {
  const v = str(fd, key);
  return v === 'yes' ? true : v === 'no' ? false : null;
}

function errorMessage(err: unknown): string {
  if (isPresentable(err)) return sharedErrorMessage(err);
  const raw = err instanceof Error ? err.message : String(err);
  // The duplicate-name violation is the one people will actually hit, and Postgres's own wording
  // is unreadable. Say what happened and why it is refused.
  if (/items_org_name_key/.test(raw)) {
    return 'An item with that name already exists — names are one per organisation, ignoring case. To reuse the name, ask a super-admin to rename the existing item first.';
  }
  if (/items_org_code_key/.test(raw)) {
    return "That item code is already in use. To reuse it, ask a super-admin to change the existing item's code first.";
  }
  return sharedErrorMessage(err);
}

/** ⭐ Manager and admin ask. The similarity warning is returned to them immediately. */
export async function requestItemAction(formData: FormData): Promise<void> {
  const actor = await requireActor();
  let warning = '';
  try {
    // T-386 I3: a request takes no code; the domain judges only name, kind and unit, so a posted `code` is neither read nor judged.
    const result = await withOrgPrincipal(actor.orgId, (tx) =>
      requestItem(tx, actor, {
        name: str(formData, 'name'),
        // T-386 R6: a request takes no code (I3); whatever a hand-made form posts is not read.
        kind: str(formData, 'kind') as ItemKind,
        baseUnit: str(formData, 'baseUnit') as BaseUnit,
        reason: str(formData, 'reason') || null,
        // T-443 R1: optional "Variation of"; blank means none.
        variantOfItemId: str(formData, 'variantOfItemId') || null,
        // T-502 S1: the expense category travels with the request; the approver may change it.
        expenseCategoryId: str(formData, 'expenseCategoryId') || null,
        expenseSubcategoryId: str(formData, 'expenseSubcategoryId') || null, // T-502 section 11
        // T-378 R7 (DEF-599): the ticks travel with the request, so approval can carry them to the item.
        isPurchasable: flag(formData, 'isPurchasable'),
        sellableRetail: flag(formData, 'sellableRetail'),
        sellableWholesale: flag(formData, 'sellableWholesale'),
      }),
    );
    warning = result.similarWarning ?? '';
  } catch (err) {
    // The failed transaction has rolled back. Re-authorise the contextual read in a fresh one.
    if (resolveConstraintName(err) === 'item_requests_open_name_key') {
      const winner = await withOrgPrincipal(actor.orgId, async (tx) => {
        if (!(await can(tx, actor, 'manage_items', {}))) return undefined;
        return itemsRepo.findOpenRequestByName(tx, actor.orgId, normaliseItemName(str(formData, 'name')));
      });
      if (winner) return await redirectWithFlash('/items', {}, { error: openItemRequestSentence(winner) });
    }

    return await redirectWithFlash('/items', {}, { error: errorMessage(err) });
  }
  return await redirectWithFlash(
    '/items',
    {},
    warning
      ? { ok: 'Request submitted for an admin to approve.', warning }
      : { ok: 'Request submitted for an admin to approve.' },
  );
}

/** ⛔ Super-admin only — creating an item outright, skipping the request queue. */
export async function createItemAction(formData: FormData): Promise<void> {
  const actor = await requireActor();
  try {
    await withOrgPrincipal(actor.orgId, async (tx) => {
      // T-440 S9 (iii): `createItem` is also called by the master-data script, so the field check stays here, and runs only for
      // a caller its first authorize() ('approve_item') would let in; anyone else is refused by that gate before any field sentence.
      if (await can(tx, actor, 'approve_item', {})) assertFieldRules(ITEMS_REQUEST_RULES, formData);
      return createItem(tx, actor, {
        // T-386 R5/R7: blank or absent allocates from the name; a typed code is a super-admin override.
        code: str(formData, 'code') || undefined,
        name: str(formData, 'name'),
        kind: str(formData, 'kind') as ItemKind,
        baseUnit: str(formData, 'baseUnit') as BaseUnit,
        notes: str(formData, 'notes') || null,
        variantOfItemId: str(formData, 'variantOfItemId') || null, // T-443 R1
        expenseCategoryId: str(formData, 'expenseCategoryId') || null, // T-502 S1
        expenseSubcategoryId: str(formData, 'expenseSubcategoryId') || null, // T-502 section 11
        // ⭐ DEF-130. Read from the form — a missing checkbox is an explicit "no", which for
        // `isPurchasable` means the form's default-ticked box was deliberately unticked.
        isPurchasable: flag(formData, 'isPurchasable'),
        sellableRetail: flag(formData, 'sellableRetail'),
        sellableWholesale: flag(formData, 'sellableWholesale'),
      });
    });
  } catch (err) {
    return await redirectWithFlash('/items', {}, { error: errorMessage(err) });
  }
  return await redirectWithFlash('/items', {}, { ok: 'Item added.' });
}

/**
 * ⭐ DEF-130. The ORGANISATION's answer for an existing item. `manage_items` — a manager or admin,
 * not the super-admin bar that creating the identity itself carries.
 */
export async function updateItemFlagsAction(formData: FormData): Promise<void> {
  const actor = await requireActor();
  const itemId = str(formData, 'itemId');
  try {
    await withOrgPrincipal(actor.orgId, (tx) =>
      updateItem(tx, actor, itemId, {
        isPurchasable: flag(formData, 'isPurchasable'),
        sellableRetail: flag(formData, 'sellableRetail'),
        sellableWholesale: flag(formData, 'sellableWholesale'),
      }),
    );
  } catch (err) {
    return await redirectWithFlash(`/items/${itemId}`, {}, { error: errorMessage(err), typed: keepTyping(formData, ITEM_FLAGS, itemId, { actorId: actor.personId }) });
  }
  return await redirectWithFlash(`/items/${itemId}`, {}, { ok: 'Saved. Every store follows this unless it has its own answer below.' });
}

/**
 * ⭐ DEF-130. What ONE store does with the item, where it differs. All three left at "follow the
 * organisation" is not an override at all — the domain refuses that shape as noise that looks
 * like a decision — so it is treated as clearing the override, which is what the person meant.
 */
export async function setStoreSellabilityAction(formData: FormData): Promise<void> {
  const actor = await requireActor();
  const itemId = str(formData, 'itemId');
  const storeId = str(formData, 'storeId');
  const isPurchasable = tri(formData, 'isPurchasable');
  const sellableRetail = tri(formData, 'sellableRetail');
  const sellableWholesale = tri(formData, 'sellableWholesale');
  const nothingSaid = isPurchasable === null && sellableRetail === null && sellableWholesale === null;
  let message = '';
  try {
    if (nothingSaid) {
      const { cleared } = await withOrgPrincipal(actor.orgId, (tx) =>
        clearStoreSellability(tx, actor, { storeId, itemId }),
      );
      message = cleared
        ? 'Override cleared — this store follows the organisation again.'
        : 'Nothing to save: every answer was "follow the organisation", and this store already does.';
    } else {
      await withOrgPrincipal(actor.orgId, (tx) =>
        setStoreSellability(tx, actor, {
          storeId,
          itemId,
          isPurchasable,
          sellableRetail,
          sellableWholesale,
          note: str(formData, 'note') || null,
        }),
      );
      message = 'Store override saved. Only the answers you set here differ; the rest still track the organisation.';
    }
  } catch (err) {
    return await redirectWithFlash(`/items/${itemId}`, {}, { error: errorMessage(err), typed: keepTyping(formData, ITEM_STORE_SELLABILITY, storeId, { actorId: actor.personId }) });
  }
  return await redirectWithFlash(`/items/${itemId}`, {}, { ok: message });
}

export async function clearStoreSellabilityAction(formData: FormData): Promise<void> {
  const actor = await requireActor();
  const itemId = str(formData, 'itemId');
  const storeId = str(formData, 'storeId');
  let message = '';
  try {
    const { cleared } = await withOrgPrincipal(actor.orgId, (tx) =>
      clearStoreSellability(tx, actor, { storeId, itemId }),
    );
    message = cleared ? 'Override cleared — this store follows the organisation again.' : 'This store had no override to clear.';
  } catch (err) {
    return await redirectWithFlash(`/items/${itemId}`, {}, { error: errorMessage(err) });
  }
  return await redirectWithFlash(`/items/${itemId}`, {}, { ok: message });
}

/** ⛔ T-378 R4. Super-admin only (`approve_item`), and only while the item has no history (the database decides). */
export async function changeItemUnitAction(formData: FormData): Promise<void> {
  const actor = await requireActor();
  const itemId = str(formData, 'itemId');
  const baseUnit = str(formData, 'baseUnit') as BaseUnit;
  let message = '';
  try {
    const { changed } = await withOrgPrincipal(actor.orgId, (tx) =>
      changeItemBaseUnit(tx, actor, { itemId, baseUnit }),
    );
    message = changed ? `Unit changed to ${baseUnit}.` : `The unit is already ${baseUnit}.`;
  } catch (err) {
    // T-378 S4-R2 (DEF-600): the generic approve_item sentence names the wrong verb; say the real reason.
    if (err instanceof AuthorizationError) {
      return await redirectWithFlash(`/items/${itemId}`, {}, { error: "Only a super-admin can change an item's unit.", typed: keepTyping(formData, ITEM_UNIT, itemId, { actorId: actor.personId }) });
    }
    return await redirectWithFlash(`/items/${itemId}`, {}, { error: errorMessage(err), typed: keepTyping(formData, ITEM_UNIT, itemId, { actorId: actor.personId }) });
  }
  return await redirectWithFlash(`/items/${itemId}`, {}, { ok: message });
}

/** ⛔ T-383 R1. Super-admin only (`approve_item`). A blank goes to the database as blank, so its CHECK speaks. */
export async function renameItemAction(formData: FormData): Promise<void> {
  const actor = await requireActor();
  const itemId = str(formData, 'itemId');
  let message = '';
  try {
    const { changed } = await withOrgPrincipal(actor.orgId, async (tx) => {
      // T-440 S9 (iii): the field check stays here, and runs only for a caller `renameItem`'s first authorize()
      // ('approve_item') would let in; anyone else is refused by that gate before any field sentence.
      if (await can(tx, actor, 'approve_item', {})) assertFieldRules(ITEMS_RENAME_RULES, formData);
      return renameItem(tx, actor, {
        itemId,
        name: str(formData, 'name'),
        code: str(formData, 'code'),
        // T-386 R8 (q4): the code stays unless this tick is on.
        adoptSuggestedCode: flag(formData, 'adoptSuggestedCode'),
      });
    });
    message = changed ? 'Renamed.' : 'Nothing to change.';
  } catch (err) {
    if (err instanceof AuthorizationError) {
      return await redirectWithFlash(`/items/${itemId}`, {}, { error: 'Only a super-admin can rename, retire or restore an item.', typed: keepTyping(formData, ITEM_RENAME, itemId, { actorId: actor.personId }) });
    }
    // The rename form is on the item's own page, so here (and only here) the way out is the page itself.
    return await redirectWithFlash(`/items/${itemId}`, {}, { error: errorMessage(err).replace('ask a super-admin to rename the existing item first.', 'rename the existing item on its page first.').replace("ask a super-admin to change the existing item's code first.", "change the existing item's code on its page first."), typed: keepTyping(formData, ITEM_RENAME, itemId, { actorId: actor.personId }) });
  }
  return await redirectWithFlash(`/items/${itemId}`, {}, { ok: message });
}

/** Shown in the Retire section when the form arrives without a clear Retire or Restore choice. Nothing is written. */
const RETIRE_CHOICE_SENTENCE = 'Choose Retire or Restore, then try again.';

/** ⛔ T-383 R3. Retire (`inactive`) or restore (`active`); super-admin only (`approve_item`). Reversible, audited. */
export async function setItemStatusAction(formData: FormData): Promise<void> {
  const actor = await requireActor();
  const itemId = str(formData, 'itemId');
  const requested = str(formData, 'status');
  if (requested !== 'active' && requested !== 'inactive') {
    return await redirectWithFlash(`/items/${itemId}`, {}, { error: RETIRE_CHOICE_SENTENCE }, { anchor: 'retire' });
  }
  const status = requested;
  let message = '';
  try {
    // T-412 Tier R: RETIRING needs the item's name retyped (the server compares it with the name IT loads); restoring is not
    // destructive and needs nothing. The operation is the one requested here, never a flag the form claims.
    if (status === 'inactive') {
      const target = await loadDestructiveTarget(actor, 'item', itemId, ['approve_item']);
      if (!retypeMatches(str(formData, 'confirmName'), target.name ?? '')) throw retypeRefusalError(target.name ?? '');
    }
    const { changed } = await withOrgPrincipal(actor.orgId, (tx) => setItemStatus(tx, actor, { itemId, status }));
    message = !changed ? 'No change: it already is.' : status === 'inactive' ? 'Retired. Its records stay.' : 'Restored.';
  } catch (err) {
    if (err instanceof AuthorizationError) {
      return await redirectWithFlash(`/items/${itemId}`, {}, { error: 'Only a super-admin can rename, retire or restore an item.' }, { anchor: 'retire' });
    }
    return await redirectWithFlash(`/items/${itemId}`, {}, { error: errorMessage(err) }, { anchor: 'retire' });
  }
  return await redirectWithFlash(`/items/${itemId}`, {}, { ok: message }, { anchor: 'retire' });
}

export async function approveItemRequestAction(formData: FormData): Promise<void> {
  const actor = await requireActor();
  // T-378 R5 / REV-11: the approve form always submits `baseUnit`. Absent field -> undefined (the request's
  // value); a blank submitted field stays '' and the CHECK refuses it.
  const confirmed = formData.has('baseUnit');
  let approvedCode = '';
  try {
    const approved = await withOrgPrincipal(actor.orgId, (tx) =>
      approveItemRequest(tx, actor, {
        requestId: str(formData, 'requestId'),
        note: str(formData, 'note') || null,
        // T-386 R7: blank or absent allocates from the request's name; a typed code is a super-admin override.
        code: str(formData, 'code') || undefined,
        baseUnit: confirmed ? (str(formData, 'baseUnit') as BaseUnit) : undefined,
        isPurchasable: confirmed ? flag(formData, 'isPurchasable') : undefined,
        sellableRetail: confirmed ? flag(formData, 'sellableRetail') : undefined,
        sellableWholesale: confirmed ? flag(formData, 'sellableWholesale') : undefined,
        // T-443 R1: the approve form always submits the select; blank clears the requester's choice, a value sets it.
        variantOfItemId: formData.has('variantOfItemId') ? str(formData, 'variantOfItemId') || null : undefined,
        // T-502 S1/S2: the approve form carries the category (pre-selected to the requester's); blank keeps the request's, and the domain
        // refuses a purchasable item that still has none.
        expenseCategoryId: str(formData, 'expenseCategoryId') || undefined,
        // T-502 section 11: blank keeps the request's (while it fits the category); the domain requires one when the category has some.
        expenseSubcategoryId: formData.has('expenseSubcategoryId') ? str(formData, 'expenseSubcategoryId') || undefined : undefined,
      }),
    );
    approvedCode = approved.code;
  } catch (err) {
    return await redirectWithFlash('/items', {}, { error: errorMessage(err) });
  }
  return await redirectWithFlash('/items', {}, { ok: `Approved as ${approvedCode}.` });
}

/**
 * T-386 R10. What `ItemCodeField` calls while a name is typed: the suggested code and the items that already share its letters.
 * Read-only. A person without `manage_items` gets the empty answer rather than a throw (the field simply shows nothing).
 */
export async function suggestItemCodeAction(name: string, forItemId?: string): Promise<ItemCodeSuggestion> {
  const actor = await requireActor();
  return withOrgPrincipal(actor.orgId, async (tx) => {
    // T-402 S2 (A2): the non-logging check, so typing a name is not a logged denial for someone without manage_items.
    if (!(await can(tx, actor, 'manage_items', {}))) return { stem: null, code: null, full: false, sameStem: [] };
    return suggestItemCode(tx, actor, { name, ...(forItemId ? { forItemId } : {}) });
  });
}

export async function rejectItemRequestAction(formData: FormData): Promise<void> {
  const actor = await requireActor();
  try {
    await withOrgPrincipal(actor.orgId, async (tx) => {
      // T-440 S9 (iii): the field check stays here, and runs only for a caller `rejectItemRequest`'s first authorize()
      // ('approve_item_request', T-502 S2) would let in; anyone else is refused by that gate before any field sentence.
      if (await can(tx, actor, 'approve_item_request', {})) assertFieldRules(ITEMS_REJECT_RULES, formData);
      return rejectItemRequest(tx, actor, {
        requestId: str(formData, 'requestId'),
        note: str(formData, 'note'),
      });
    });
  } catch (err) {
    return await redirectWithFlash('/items', {}, { error: errorMessage(err) });
  }
  return await redirectWithFlash('/items', {}, { ok: 'Rejected, with your reason recorded for the requester.' });
}

/** T-502 S1. Admin (`approve_item_request`): give an item another name people type for it. */
export async function addItemAliasAction(formData: FormData): Promise<void> {
  const actor = await requireActor();
  const itemId = str(formData, 'itemId');
  try {
    await withOrgPrincipal(actor.orgId, (tx) => addItemAlias(tx, actor, { itemId, alias: str(formData, 'alias') }));
  } catch (err) {
    if (err instanceof AuthorizationError) {
      return await redirectWithFlash(`/items/${itemId}`, {}, { error: 'Only an admin can add other names to an item.', typed: keepTyping(formData, ITEM_ALIAS, itemId, { actorId: actor.personId }) }, { anchor: 'aliases' });
    }
    return await redirectWithFlash(`/items/${itemId}`, {}, { error: errorMessage(err), typed: keepTyping(formData, ITEM_ALIAS, itemId, { actorId: actor.personId }) }, { anchor: 'aliases' });
  }
  return await redirectWithFlash(`/items/${itemId}`, {}, { ok: 'Other name added. The item picker now finds it by that name too.' }, { anchor: 'aliases' });
}

/** T-502 S1. Admin (`approve_item_request`): take an other-name off an item. */
export async function removeItemAliasAction(formData: FormData): Promise<void> {
  const actor = await requireActor();
  const itemId = str(formData, 'itemId');
  let message = '';
  try {
    const { removed } = await withOrgPrincipal(actor.orgId, (tx) => removeItemAlias(tx, actor, { aliasId: str(formData, 'aliasId') }));
    message = removed ? 'Other name removed.' : 'That other name was already gone.';
  } catch (err) {
    if (err instanceof AuthorizationError) {
      return await redirectWithFlash(`/items/${itemId}`, {}, { error: 'Only an admin can remove other names from an item.' }, { anchor: 'aliases' });
    }
    return await redirectWithFlash(`/items/${itemId}`, {}, { error: errorMessage(err) }, { anchor: 'aliases' });
  }
  return await redirectWithFlash(`/items/${itemId}`, {}, { ok: message }, { anchor: 'aliases' });
}

/** T-502 S1/S2. Admin (`approve_item_request`): set or change the expense category an item is bought under. */
export async function setItemExpenseCategoryAction(formData: FormData): Promise<void> {
  const actor = await requireActor();
  const itemId = str(formData, 'itemId');
  const expenseCategoryId = str(formData, 'expenseCategoryId') || null;
  let message = '';
  try {
    const { changed } = await withOrgPrincipal(actor.orgId, (tx) => setItemExpenseCategory(tx, actor, { itemId, expenseCategoryId, expenseSubcategoryId: str(formData, 'expenseSubcategoryId') || null }));
    message = changed ? 'Expense category saved.' : 'No change.';
  } catch (err) {
    if (err instanceof AuthorizationError) {
      return await redirectWithFlash(`/items/${itemId}`, {}, { error: "Only an admin can change an item's expense category.", typed: keepTyping(formData, ITEM_CATEGORY, itemId, { actorId: actor.personId }) }, { anchor: 'category' });
    }
    return await redirectWithFlash(`/items/${itemId}`, {}, { error: errorMessage(err), typed: keepTyping(formData, ITEM_CATEGORY, itemId, { actorId: actor.personId }) }, { anchor: 'category' });
  }
  return await redirectWithFlash(`/items/${itemId}`, {}, { ok: message }, { anchor: 'category' });
}

/** ⛔ T-443 R1. Super-admin only (`approve_item`): make this item a variation of another, or detach it (blank parent). */
export async function setItemVariantOfAction(formData: FormData): Promise<void> {
  const actor = await requireActor();
  const itemId = str(formData, 'itemId');
  const parentId = str(formData, 'parentId') || null;
  let message = '';
  try {
    const { changed } = await withOrgPrincipal(actor.orgId, (tx) => setItemVariantOf(tx, actor, { itemId, parentId }));
    message = !changed ? 'No change.' : parentId ? 'Saved. This item is now a variation.' : 'Detached. This item is top-level again.';
  } catch (err) {
    if (err instanceof AuthorizationError) {
      return await redirectWithFlash(`/items/${itemId}`, {}, { error: 'Only a super-admin can group items as variations.', typed: keepTyping(formData, ITEM_VARIANT, itemId, { actorId: actor.personId }) }, { anchor: 'variation' });
    }
    return await redirectWithFlash(`/items/${itemId}`, {}, { error: errorMessage(err), typed: keepTyping(formData, ITEM_VARIANT, itemId, { actorId: actor.personId }) }, { anchor: 'variation' });
  }
  return await redirectWithFlash(`/items/${itemId}`, {}, { ok: message }, { anchor: 'variation' });
}

/** ⛔ T-443 R2. Super-admin only (`approve_item`): "these two are different items - stop asking". */
export async function dismissDuplicatePairAction(formData: FormData): Promise<void> {
  const actor = await requireActor();
  try {
    await withOrgPrincipal(actor.orgId, (tx) =>
      dismissDuplicatePair(tx, actor, {
        itemAId: str(formData, 'itemAId'),
        itemBId: str(formData, 'itemBId'),
        note: str(formData, 'note') || null,
      }),
    );
  } catch (err) {
    if (err instanceof AuthorizationError) {
      return await redirectWithFlash('/items', {}, { error: 'Only a super-admin can mark two items as different.' });
    }
    return await redirectWithFlash('/items', {}, { error: errorMessage(err) });
  }
  return await redirectWithFlash('/items', {}, { ok: 'Marked as different items. They will not be suggested as a duplicate again.' });
}

/** ⛔ T-443 R2. Super-admin only (`approve_item`): put a dismissed pair back in the look-alike panel. */
export async function undoDuplicateDismissalAction(formData: FormData): Promise<void> {
  const actor = await requireActor();
  try {
    await withOrgPrincipal(actor.orgId, (tx) => undoDuplicateDismissal(tx, actor, { dismissalId: str(formData, 'dismissalId') }));
  } catch (err) {
    if (err instanceof AuthorizationError) {
      return await redirectWithFlash('/items', {}, { error: 'Only a super-admin can undo that.' });
    }
    return await redirectWithFlash('/items', {}, { error: errorMessage(err) });
  }
  return await redirectWithFlash('/items', {}, { ok: 'Undone. If the two still look alike they will be suggested again.' });
}

/** ⛔ Super-admin only, and effectively irreversible — every reference moves to the winner. */
export async function mergeItemsAction(formData: FormData): Promise<void> {
  const actor = await requireActor();
  let summary = '';
  try {
    const report = await withOrgPrincipal(actor.orgId, (tx) =>
      mergeItems(tx, actor, {
        loserId: str(formData, 'loserId'),
        winnerId: str(formData, 'winnerId'),
      }),
    );
    summary =
      `Merged. Moved ${report.invoiceLines} invoice line(s), ${report.priceListRates} price ` +
      `list rate(s) and ${report.supplierLinks} supplier link(s).`;
  } catch (err) {
    return await redirectWithFlash('/items', {}, { error: errorMessage(err) });
  }
  return await redirectWithFlash('/items', {}, { ok: summary });
}

/**
 * T-690: the look-alike panel's "which one do you keep?" — one radio choice (`keepId`) + one "Keep this one" button, instead
 * of a "Keep “A”" and a "Keep “B”" button each. `keepId` must be one of the pair; the other becomes the loser. The merge
 * itself — and its super-admin gate — stays in `mergeItems` through `mergeItemsAction`.
 */
export async function mergeItemPairAction(formData: FormData): Promise<void> {
  const aId = str(formData, 'aId');
  const bId = str(formData, 'bId');
  const keepId = str(formData, 'keepId');
  if (!keepId || (keepId !== aId && keepId !== bId) || aId === bId) {
    return await redirectWithFlash('/items', {}, { error: 'Pick which of the two items to keep.' });
  }
  const fd = new FormData();
  fd.set('winnerId', keepId);
  fd.set('loserId', keepId === aId ? bId : aId);
  return mergeItemsAction(fd);
}

/**
 * ⭐ T-638. Say how the price a commissary charges stores for this item is worked out (the Wholesale row on /items/[id]).
 * `manage_price_lists` (admin only; Ian 25 Nov). T-440 S9 G6: the field check runs only for a caller `setItemPricing`'s own authorize() would let in, so
 * a person without the right is told "you may not", never "your amount is wrong". A figure the chosen rule does not use is
 * not sent on, so a stale amount from another rule never reaches the row.
 */
export async function setItemPricingAction(formData: FormData): Promise<void> {
  const actor = await requireActor();
  const itemId = str(formData, 'itemId');
  const pricingMode = str(formData, 'pricingMode') as 'fixed' | 'fixed_markup' | 'percent_markup';
  try {
    await withOrgPrincipal(actor.orgId, async (tx) => {
      if (await can(tx, actor, 'manage_price_lists', {})) assertFieldRules(ITEMS_PRICING_RULES, formData);
      return setItemPricing(tx, actor, {
        itemId,
        pricingMode,
        fixedAmount: pricingMode === 'fixed' ? str(formData, 'fixedAmount') : null,
        fixedMarkupAmount: pricingMode === 'fixed_markup' ? str(formData, 'fixedMarkupAmount') : null,
        markupPercent: pricingMode === 'percent_markup' ? str(formData, 'markupPercent') : null,
        marginAlertThresholdPct: str(formData, 'marginAlertThresholdPct') || null,
      });
    });
  } catch (err) {
    if (err instanceof AuthorizationError) {
      return await redirectWithFlash(`/items/${itemId}`, {}, { error: 'Only an admin can set the price to stores.', typed: keepTyping(formData, ITEM_PRICING, itemId, { actorId: actor.personId }) });
    }
    return await redirectWithFlash(`/items/${itemId}`, {}, { error: errorMessage(err), typed: keepTyping(formData, ITEM_PRICING, itemId, { actorId: actor.personId }) });
  }
  return await redirectWithFlash(`/items/${itemId}`, {}, { ok: 'Saved. Commissary orders to your stores now use this price.' });
}

/**
 * T-638. The live line under the pricing form: what the figures typed so far would charge, against the cost as it stands now.
 * Judged by `computeBranchPrice` itself (the one price rule), with the cost derived here, never taken from the browser.
 * Null: nothing to say yet (not allowed, a figure not typed or not a number, or no delivery cost for a markup rule).
 */
export async function previewItemPricingAction(input: {
  itemId: string;
  pricingMode: string;
  fixedAmount?: string;
  fixedMarkupAmount?: string;
  markupPercent?: string;
  marginAlertThresholdPct?: string;
}): Promise<{ price: string; marginPct: string | null; marginAlert: boolean } | null> {
  const actor = await requireActor();
  const mode = input.pricingMode;
  if (mode !== 'fixed' && mode !== 'fixed_markup' && mode !== 'percent_markup') return null;
  return withOrgPrincipal(actor.orgId, async (tx) => {
    if (!(await can(tx, actor, 'manage_price_lists', {}))) return null;
    const basis = await itemsRepo.costBasisFor(tx, actor.orgId, String(input.itemId ?? ''));
    if (!basis && mode !== 'fixed') return null;
    const figure = (v: string | undefined) => (v && v.trim() !== '' ? v.trim().replace(/,/g, '') : null);
    try {
      const r = computeBranchPrice(
        {
          pricingMode: mode,
          fixedAmount: mode === 'fixed' ? figure(input.fixedAmount) : null,
          fixedMarkupAmount: mode === 'fixed_markup' ? figure(input.fixedMarkupAmount) : null,
          markupPercent: mode === 'percent_markup' ? figure(input.markupPercent) : null,
          marginAlertThresholdPct: figure(input.marginAlertThresholdPct),
        },
        basis?.basis ?? '0',
      );
      return { price: r.price, marginPct: r.marginPct, marginAlert: r.marginAlert };
    } catch {
      return null;
    }
  });
}
