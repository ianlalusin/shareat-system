/**
 * The item master. T-145 — `docs/tasks/145-item-master-and-invoice-lines.md`.
 *
 * ⭐ One identity per purchasable thing, org-wide, with one canonical unit. That is the whole
 * feature: everything else (price history, supplier comparison, and eventually T-146's OCR
 * matching) is a query that only becomes answerable once the identity exists.
 *
 * ⛔ No cost lives here. `itemsRepo.priceHistory` derives it from invoice lines — v1's stored
 * `costPerUnit` is zero on 71% of its items, which is what a snapshot nobody maintains looks
 * like after a year.
 */
import { accessRepo, auditLogRepo, expensesRepo, itemCodesRepo, itemsRepo, type InvoiceLineInput, type ItemRequestRow, type MergeReport, type OpenRequestHit, type SimilarItem, type Tx } from '@shareat/db';
import type { BaseUnit, ItemKind, ItemStatus, PurchaseUnit } from '@shareat/db/schema';
import { computeBranchPrice, type BranchPrice } from './branch-price';
import { authorize, holdsSuperAdminAuthority, type Actor } from '@shareat/auth';
import { decimal, toCentavos, type Decimal } from '@shareat/core/money';
import { parseDecimalInput, parseMoneyInput } from '../shared/money-input';
import { parseQuantityInput } from '../shared/quantity-input';
import { isPositiveQuantity, toThousandths, type Quantity } from '../stock/quantity';
import { parseFourDecimalCost } from '../commissary/catalogue';
import { gone, humanDate, refuse } from '../shared/refusal';
import { atField } from '../shared/field-refusal';
import { toBusinessDate } from '@shareat/core/datetime';
import { notActiveItemSentence } from './not-active';
import { assertHoldsStore } from './held-store';
import { formatItemCode, itemCodeStem, parseItemCode } from './code';
import { allocateItemCode, requireItemCodeStem, validateItemCodeOverride } from './code-allocation';
import { assertFieldRules } from '../shared/field-rules-assert';
import { ITEMS_APPROVE_RULES, ITEMS_REQUEST_RULES, ITEMS_UNIT_RULES } from '../field-rules/items';

export { ITEM_CODE_RE, formatItemCode, itemCodeStem, parseItemCode } from './code';
export { allocateItemCode, requireItemCodeStem } from './code-allocation';
export * from './import';

/**
 * ⭐ T-443 R4. Every item and request NAME is written trimmed with inner whitespace collapsed to one space, so
 * "Pork  belly" and "Pork belly" are one name to the guard, the unique index and the person reading the list.
 */
export function normaliseItemName(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ');
}

/** T-443: one sentence for both the normal refusal and a request that lost a concurrent insert race. */
export function openItemRequestSentence(open: Pick<OpenRequestHit, 'name' | 'requestedByName' | 'requestedAt'>): string {
  return `${open.requestedByName} already asked for "${open.name}" on ${humanDate(toBusinessDate(open.requestedAt))}; it is waiting for an admin to approve.`;
}

/**
 * ⭐ T-443 R4/R5. The one sentence for "that name is taken", used by the request-time guard AND the approval-time guard so the
 * two say the same thing. Any status counts: a retired or merged item still owns its name (`items_org_name_key` is status-blind).
 * Throws a plain-English refusal naming the existing item and its code; returns when the name is free. `items_org_name_key`
 * stays the backstop for the race between this read and the write.
 */
async function assertItemNameFree(trx: Tx, orgId: string, name: string): Promise<void> {
  const hit = await itemsRepo.findItemByName(trx, orgId, name);
  if (!hit) {
    await assertNameNotAnAlias(trx, orgId, name);
    return;
  }
  const label = `"${hit.name}" (${hit.code})`;
  let sentence: string;
  if (hit.status === 'merged') {
    const into = hit.mergedIntoName ? `"${hit.mergedIntoName}"${hit.mergedIntoCode ? ` (${hit.mergedIntoCode})` : ''}` : 'another item';
    sentence = `An item called ${label} already exists, but it was merged into ${into}. Use that item instead.`;
  } else if (hit.status === 'inactive') {
    sentence = `An item called ${label} already exists and is retired. Ask a super-admin to reactivate it instead of adding it again.`;
  } else {
    sentence = `An item called ${label} already exists. Use that item, or choose a different name.`;
  }
  throw refuse(`item name already in use: ${hit.id}`, sentence);
}

/**
 * ⭐ T-502 S1 (R5). The other half of "an alias is never an item name": a NAME that an alias already holds is refused, so the picker
 * never has two answers for one word. The database trigger `items_name_alias_guard` is the backstop; this speaks first.
 */
async function assertNameNotAnAlias(trx: Tx, orgId: string, name: string): Promise<void> {
  const hit = await itemsRepo.findAliasByText(trx, orgId, name);
  if (!hit) return;
  const s = `"${name}" is already another name for "${hit.itemName}" (${hit.itemCode}). Use that item, or choose a different name.`;
  throw refuse(`item name is an alias: ${hit.id}`, s);
}

/** ⭐ T-502 S1/S2. An expense category an item or request may name: one of THIS org's, and not retired. Plain words; the same-org FK is the backstop. */
async function assertUsableExpenseCategory(trx: Tx, orgId: string, categoryId: string): Promise<void> {
  const cat = await expensesRepo.getCategoryById(trx, orgId, categoryId);
  if (!cat) {
    const s = "That expense category is not one of this organisation's categories. Pick one from the list.";
    throw refuse(`expense category ${categoryId} not found in org`, s);
  }
  if (!cat.isActive) {
    const s = `The expense category "${cat.category}" is retired. Pick an active one.`;
    throw refuse(`expense category ${categoryId} is retired`, s);
  }
}

/**
 * ⭐ T-502 section 11. A sub-category an item or request may name: one of THIS org's, active, and under the category chosen for the same
 * row. Plain words; the same-org FK and the trigger `items_subcategory_matches_category` are the backstops.
 */
async function assertUsableSubcategory(trx: Tx, orgId: string, subcategoryId: string, categoryId: string | null): Promise<void> {
  const sub = await expensesRepo.getSubcategoryById(trx, orgId, subcategoryId);
  if (!sub) {
    const s = "That sub-category is not one of this organisation's sub-categories. Pick one from the list.";
    throw refuse(`sub-category ${subcategoryId} not found in org`, s);
  }
  if (!sub.isActive) {
    const s = `The sub-category "${sub.name}" is retired. Pick an active one.`;
    throw refuse(`sub-category ${subcategoryId} is retired`, s);
  }
  if (categoryId === null || sub.categoryId !== categoryId) {
    const s = categoryId === null
      ? 'Pick the expense category first; a sub-category belongs to one.'
      : `The sub-category "${sub.name}" belongs to a different expense category than the one chosen. Pick a sub-category under the chosen category.`;
    throw refuse(s, s);
  }
}

/** ⭐ T-502 section 11. When the chosen category has an active sub-category, an approved item must carry one (otherwise optional). */
async function requireSubcategoryWhenOffered(trx: Tx, orgId: string, categoryId: string | null, subcategoryId: string | null): Promise<void> {
  if (categoryId === null || subcategoryId !== null) return;
  const offered = await expensesRepo.listSubcategories(trx, orgId, { categoryId, activeOnly: true });
  if (offered.length > 0) {
    const s = 'Pick a sub-category for this item: its expense category has them, and the item needs one so its cost lands in the right group.';
    throw refuse(s, s);
  }
}

/**
 * ⭐ T-502 S1 (R6). A service (rent, power, water, internet) is counted as "each", is always something you buy and is never sold. The
 * database CHECKs `items_service_*` are the rule; this speaks. `flags` are the values as they will be stored (absent = the default).
 */
function assertServiceShape(
  kind: ItemKind,
  baseUnit: BaseUnit,
  flags: { isPurchasable?: boolean; sellableRetail?: boolean; sellableWholesale?: boolean },
): void {
  if (kind !== 'service') return;
  const bad = (s: string): never => {
    throw refuse(`service item shape: ${s}`, s);
  };
  if (baseUnit !== 'pcs') bad('A service (rent, power, water...) is counted as "each", so its unit must be pcs.');
  if (flags.isPurchasable === false) bad('A service (rent, power, water...) is always something you buy.');
  if (flags.sellableRetail === true || flags.sellableWholesale === true) bad('A service (rent, power, water...) cannot be sold; it is only bought.');
}

async function isSuperAdminAuthority(trx: Tx, actor: Actor): Promise<boolean> {
  const role = await accessRepo.activeRoleForPerson(trx, actor.personId, actor.orgId);
  return holdsSuperAdminAuthority(trx, actor, role?.role);
}

/**
 * ⭐ T-443 R1. The domain's plain-English mirror of the database trigger `items_variant_guard` (the rule lives there; this
 * exists to speak). `child.id` is the item being made a variation, absent for a request that has no item yet.
 */
async function assertCanBeVariationOf(
  trx: Tx,
  orgId: string,
  parentId: string,
  child: { id?: string; kind: ItemKind },
): Promise<void> {
  if (child.id !== undefined && child.id === parentId) {
    const s = 'An item cannot be a variation of itself.';
    throw refuse(s, s);
  }
  // T-502 A6: the database refuses it too (items_service_not_variation_check); a service is not a size or brand of anything.
  if (child.kind === 'service') {
    const s = 'A service (rent, power, water...) cannot be a variation of another item.';
    throw refuse(s, s);
  }
  const parent = await itemsRepo.getItemById(trx, orgId, parentId);
  if (!parent) throw gone(`variant parent ${parentId} does not exist.`, 'item');
  if (parent.kind === 'service') {
    const s = `"${parent.name}" is a service (rent, power, water...), and a service cannot have variations.`;
    throw refuse(s, s);
  }
  if (parent.variantOfItemId !== null) {
    const s = `"${parent.name}" is itself a variation, and variations go one level only. Pick its top-level item instead.`;
    throw refuse(s, s);
  }
  if (parent.status === 'merged') {
    const s = `"${parent.name}" was merged into another item, so it cannot have variations. Use the item it was merged into.`;
    throw refuse(s, s);
  }
  if (parent.kind !== child.kind) {
    const s = `A variation must be the same kind as "${parent.name}" (${parent.kind}), not ${child.kind}.`;
    throw refuse(s, s);
  }
  if (child.id !== undefined && (await itemsRepo.countVariationsOf(trx, orgId, child.id)) > 0) {
    const s = 'This item already has variations of its own, so it cannot become a variation. Move or detach its variations first.';
    throw refuse(s, s);
  }
}

export interface CreateItemInput {
  /**
   * ⭐ T-386. Absent or blank: the code is allocated from the name (`CHWN-001`). Present: a super-admin OVERRIDE, validated
   * (shape, number above the stem's mark) and upper-cased. Only `approve_item` paths accept a code at all.
   */
  code?: string;
  name: string;
  kind: ItemKind;
  baseUnit: BaseUnit;
  notes?: string | null;
  /** ⭐ T-443 R1. Optional: make the new item a variation of this top-level item. */
  variantOfItemId?: string | null;
  /** ⭐ T-149. Default: purchasable, sold to nobody — the commonest case by far. */
  isPurchasable?: boolean;
  sellableRetail?: boolean;
  sellableWholesale?: boolean;
  /** ⭐ T-502 S1. Optional on a direct add; an existing item may be given one later (`setItemExpenseCategory`). */
  expenseCategoryId?: string | null;
  /** ⭐ T-502 section 11. Optional; must belong to `expenseCategoryId`. */
  expenseSubcategoryId?: string | null;
}

/**
 * ⛔ **Super-admin only** (Ian, 2026-08-28). Everyone else calls `requestItem` and waits.
 *
 * An item is the identity every price, every supplier link and every future OCR match keys on.
 * A duplicate is not a row you delete afterwards — it is a price history split in two, invisibly,
 * until somebody notices the chart is wrong. One person deciding is the strongest control
 * available, and unlike a similarity threshold it does not degrade as the catalogue grows.
 */
export async function createItem(tx: Tx, actor: Actor, input: CreateItemInput): Promise<{ id: string }> {
  const run = async (trx: Tx) => {
    await authorize(trx, actor, 'approve_item', {});
    const name = normaliseItemName(input.name);
    if (!name) throw refuse('createItem: an item needs a name people will recognise.', 'An item needs a name people will recognise.');
    // T-386 R5: the name must yield a stem even when a code is typed - the name rule is independent of the code.
    const stem = requireItemCodeStem(name);
    // T-443 R5: refuse a taken name BEFORE a code is allocated (a late unique violation would burn a number).
    await assertItemNameFree(trx, actor.orgId, name);
    if (input.variantOfItemId) await assertCanBeVariationOf(trx, actor.orgId, input.variantOfItemId, { kind: input.kind });
    assertServiceShape(input.kind, input.baseUnit, input);
    if (input.expenseCategoryId) await assertUsableExpenseCategory(trx, actor.orgId, input.expenseCategoryId);
    if (input.expenseSubcategoryId) await assertUsableSubcategory(trx, actor.orgId, input.expenseSubcategoryId, input.expenseCategoryId || null);
    const typed = (input.code ?? '').trim();
    const code = typed
      ? await validateItemCodeOverride(trx, actor.orgId, typed)
      : await allocateItemCode(trx, actor.orgId, stem);
    return itemsRepo.insertItem(trx, {
      orgId: actor.orgId,
      code,
      name,
      kind: input.kind,
      baseUnit: input.baseUnit,
      notes: input.notes?.trim() || null,
      createdBy: actor.personId,
      variantOfItemId: input.variantOfItemId || null,
      expenseCategoryId: input.expenseCategoryId || null,
      expenseSubcategoryId: input.expenseSubcategoryId || null,
      isPurchasable: input.isPurchasable ?? true,
      sellableRetail: input.sellableRetail ?? false,
      sellableWholesale: input.sellableWholesale ?? false,
    });
  };
  return run(tx);
}

/**
 * ⭐ DEF-130. The three T-149 flags are editable here too — the ORG's default answer. Until
 * 2026-09-03 this signature did not admit them, so no screen could ever change what an existing
 * item is sold as, and `createItemAction` never passed them either: every item made through the
 * app was sold to nobody, and a wholesale order on it was refused by its own gate. A store that
 * disagrees with the org still says so through `setStoreSellability`, never here.
 */
export async function updateItem(
  tx: Tx,
  actor: Actor,
  itemId: string,
  values: Partial<{
    kind: ItemKind;
    notes: string | null;
    isPurchasable: boolean;
    sellableRetail: boolean;
    sellableWholesale: boolean;
  }>,
): Promise<void> {
  const run = async (trx: Tx) => {
    await authorize(trx, actor, 'manage_items', {});
    // T-378 R4: one audited path for the unit. A caller that still passes it (the type no longer admits it) is told where to go.
    if ('baseUnit' in values) {
      const sentence = "Change the unit with Change unit on the item's page.";
      throw refuse(sentence, sentence);
    }
    // T-391 S1: one audited path for the buying unit.
    if ('purchaseUnit' in values || 'purchaseFactor' in values) {
      const sentence = "Set the pack with Pack on the item's page.";
      throw refuse(sentence, sentence);
    }
    // T-383 R2: one audited path for the name and the code.
    if ('name' in values || 'code' in values) {
      const sentence = "Rename an item with Rename on the item's page.";
      throw refuse(sentence, sentence);
    }
    const item = await itemsRepo.getItemById(trx, actor.orgId, itemId);
    if (!item) throw gone(`updateItem: item ${itemId} does not exist.`, 'item');
    // T-502 (gap 5): the kind cannot cross the service line once the item has history. The database trigger items_service_kind_has_history
    // is the rule; this speaks first.
    if (values.kind !== undefined && (values.kind === 'service') !== (item.kind === 'service') && (await itemsRepo.hasServiceKindHistory(trx, itemId))) {
      const s = 'This item already has stock, delivery, usage, recipe or invoice history, so it cannot be changed to or from a service.';
      throw refuse(`updateItem: item ${itemId} has history`, s);
    }
    // T-502 S1 (R6): the values as they will be stored must still be a legal service (or not become one illegally).
    assertServiceShape(values.kind ?? item.kind, item.baseUnit, {
      isPurchasable: values.isPurchasable ?? item.isPurchasable,
      sellableRetail: values.sellableRetail ?? item.sellableRetail,
      sellableWholesale: values.sellableWholesale ?? item.sellableWholesale,
    });
    await itemsRepo.updateItem(trx, actor.orgId, itemId, values);
  };
  return run(tx);
}

/**
 * ⭐ T-378 R4/R6. Correct an item's unit. Super-admin only (`approve_item`): the unit is part of the identity
 * a super-admin approved. "Has history" is decided once, by the database (`items_base_unit_fixed`); this
 * function does not re-implement it, so a refused change surfaces as the trigger's own constraint error and
 * writes no audit row (the append comes after the UPDATE, in the same transaction).
 */
export async function changeItemBaseUnit(
  tx: Tx,
  actor: Actor,
  input: { itemId: string; baseUnit: BaseUnit },
): Promise<{ changed: boolean }> {
  const run = async (trx: Tx) => {
    await authorize(trx, actor, 'approve_item', {});
    assertFieldRules(ITEMS_UNIT_RULES, { baseUnit: input.baseUnit });
    const item = await itemsRepo.getItemById(trx, actor.orgId, input.itemId);
    if (!item) throw gone(`changeItemBaseUnit: item ${input.itemId} does not exist.`, 'item');
    if (item.baseUnit === input.baseUnit) return { changed: false };
    assertServiceShape(item.kind, input.baseUnit, {}); // T-502 R6: a service stays "each"
    // T-391 S1: the buying-unit factor is in the OLD base unit; changing the base under it would silently re-read it.
    if (item.purchaseUnit !== null) {
      const sentence = 'Clear the pack first, then change the unit.';
      throw refuse(sentence, sentence);
    }
    await itemsRepo.updateItem(trx, actor.orgId, input.itemId, { baseUnit: input.baseUnit });
    await auditLogRepo.append(trx, actor.orgId, {
      actorPersonId: actor.personId,
      action: 'change_item_base_unit',
      storeId: null,
      entityId: input.itemId,
      before: { baseUnit: item.baseUnit },
      after: { baseUnit: input.baseUnit },
      source: 'web',
    });
    return { changed: true };
  };
  return run(tx);
}

/** Round a plain decimal string with more than six places to six, half up on the magnitude; anything else is returned as typed. */
function roundToScale6(raw: string): string {
  const m = /^(-?)(\d+)\.(\d{7,})$/.exec(String(raw).trim());
  if (m === null) return raw;
  const [, sign = '', whole = '0', frac = ''] = m;
  const extra = frac.length - 6;
  // BigInt throughout: the kept digits, the dropped digits, and "dropped >= half of one unit in the sixth place".
  const dropped = BigInt(frac.slice(6));
  const up = dropped * 2n >= 10n ** BigInt(extra) ? 1n : 0n;
  const scaled = BigInt(whole + frac.slice(0, 6)) + up;
  const digits = scaled.toString().padStart(7, '0');
  return `${sign}${digits.slice(0, -6)}.${digits.slice(-6)}`;
}

/**
 * T-795. pcs and roll are counted, so a pack of them holds a whole number, 2 or more; a measure holds at most 3 decimals (the
 * order line stores the size at 3). Zero and below are left to the database CHECK, which owns that rule.
 */
function assertPackSize(baseUnit: BaseUnit, factor: string): void {
  if (!/[1-9]/.test(factor) || factor.startsWith('-')) return;
  const counted = baseUnit === 'pcs' || baseUnit === 'roll';
  const ok = counted ? /^(?!1(\.0*)?$)\d+(\.0*)?$/.test(factor) : /^\d+(\.\d{0,3}0*)?$/.test(factor);
  if (ok) return;
  const sentence = counted
    ? `A pack of ${baseUnit} holds a whole number, 2 or more.`
    : `The size of a pack can have at most 3 decimals.`;
  throw refuse(`setItemPurchaseUnit: pack size ${factor} ${baseUnit}`, sentence);
}

/**
 * ⭐ T-391 S1. Set (or clear, with both null) an item's default buying unit: `box` / `24` for a box of 24 pcs. Gated on
 * `approve_item` and audited like `changeItemBaseUnit`, because T-390 divides delivered prices by the factor. The rules
 * (both or neither; not the base unit; a listed unit; a positive finite factor) are the database's CHECKs, not
 * re-implemented here, so a refused pair surfaces as the constraint's own error and writes no audit row (the append
 * comes after the UPDATE, in the same transaction). Setting what is already set writes nothing.
 * T-795: this is the item's "Pack". A person's size must be countable (`assertPackSize`); the master-data load (`etl`) is not judged.
 */
export async function setItemPurchaseUnit(
  tx: Tx,
  actor: Actor,
  input: { itemId: string; purchaseUnit: PurchaseUnit | null; purchaseFactor: string | null; source?: 'web' | 'etl' },
): Promise<{ changed: boolean }> {
  const run = async (trx: Tx) => {
    await authorize(trx, actor, 'approve_item', {});
    const item = await itemsRepo.getItemById(trx, actor.orgId, input.itemId);
    if (!item) throw gone(`setItemPurchaseUnit: item ${input.itemId} does not exist.`, 'item');
    // Parsed AFTER authorize, before any write: a malformed or oversize factor is a sentence, never a column overflow.
    // Normalised to the column's scale (6) so the comparison, the stored value and the audit `after` are one form.
    let factor: Decimal<'14,6'> | null = null;
    if (input.purchaseFactor !== null && input.purchaseFactor !== undefined) {
      try {
        factor = parseDecimalInput(roundToScale6(input.purchaseFactor), '14,6', 'setItemPurchaseUnit: the buying-unit factor', 'The buying-unit factor');
      } catch (e) {
        const msg = (e as { userMessage?: string }).userMessage ?? (e as Error).message;
        throw refuse((e as Error).message, msg);
      }
    }
    if (input.source !== 'etl' && input.purchaseUnit !== null && factor !== null) assertPackSize(item.baseUnit, factor);
    const same =
      item.purchaseUnit === input.purchaseUnit &&
      (item.purchaseFactor === null || factor === null
        ? item.purchaseFactor === factor
        : Number(item.purchaseFactor) === Number(factor));
    if (same) return { changed: false };
    await itemsRepo.updateItem(trx, actor.orgId, input.itemId, {
      purchaseUnit: input.purchaseUnit,
      purchaseFactor: factor,
    });
    await auditLogRepo.append(trx, actor.orgId, {
      actorPersonId: actor.personId,
      action: 'set_item_purchase_unit',
      storeId: null,
      entityId: input.itemId,
      before: { purchaseUnit: item.purchaseUnit, purchaseFactor: item.purchaseFactor },
      after: { purchaseUnit: input.purchaseUnit, purchaseFactor: factor },
      source: input.source ?? 'web',
    });
    return { changed: true };
  };
  return run(tx);
}

/**
 * ⭐ T-383 R1. Rename an item: name and code, one audited path, super-admin only (`approve_item`). A blank is passed
 * to the database as blank so its CHECK speaks; it is never replaced by the old value. The comparison is exact and
 * case-sensitive. `status` is never written. The audit append comes after the UPDATE, so a refused rename writes none.
 *
 * ⭐ T-386 R8 (Ian q4 = a: the code stays on rename; the screen OFFERS the new one). `adoptSuggestedCode === true` ignores the
 * typed code: the code stays when it is of the shape and its stem is the new name's stem, else a new one is allocated.
 * Otherwise a typed code equal to the current one is unchanged (so a legacy code survives a rename before the recode), a
 * blank goes to the database as blank, and any other change is an override (shape, number above the stem's mark).
 */
export async function renameItem(
  tx: Tx,
  actor: Actor,
  input: { itemId: string; name: string; code: string; adoptSuggestedCode?: boolean },
): Promise<{ changed: boolean }> {
  const run = async (trx: Tx) => {
    await authorize(trx, actor, 'approve_item', {});
    const item = await itemsRepo.getItemById(trx, actor.orgId, input.itemId);
    if (!item) throw gone(`renameItem: item ${input.itemId} does not exist.`, 'item');
    const name = normaliseItemName(input.name); // T-443 R4: trim + collapse inner whitespace
    const typed = input.code.trim();
    let code: string;
    if (input.adoptSuggestedCode === true) {
      const stem = await atField('name', () => requireItemCodeStem(name));
      code = parseItemCode(item.code)?.stem === stem ? item.code : await atField('code', () => allocateItemCode(trx, actor.orgId, stem));
    } else if (typed === '') {
      code = typed;
    } else if (typed.toUpperCase() === item.code.toUpperCase()) {
      code = item.code; // the item's own code typed in another case is unchanged (R9)
    } else {
      code = await atField('code', () => validateItemCodeOverride(trx, actor.orgId, typed));
    }
    if (name === item.name && code === item.code) return { changed: false };
    // T-502 R5: a name an alias already holds is refused in words (items_name_alias_guard is the backstop).
    if (name.toLowerCase() !== item.name.toLowerCase()) await atField('name', () => assertNameNotAnAlias(trx, actor.orgId, name));
    await itemsRepo.updateItem(trx, actor.orgId, input.itemId, { name, code });
    await auditLogRepo.append(trx, actor.orgId, {
      actorPersonId: actor.personId,
      action: 'rename_item',
      storeId: null,
      entityId: input.itemId,
      before: { name: item.name, code: item.code },
      after: { name, code },
      source: 'web',
    });
    return { changed: true };
  };
  return run(tx);
}

/**
 * ⭐ T-383 R3. Retire (`inactive`) or restore (`active`) an item: one audited, reversible path, super-admin only
 * (`approve_item`). Not gated on history, stock, maps or recipes (the page shows them). A merged item is refused in words
 * (the database's `items_merged_shape_check` backs it; this check exists for the sentence). The audit append comes after the UPDATE.
 */
export async function setItemStatus(
  tx: Tx,
  actor: Actor,
  input: { itemId: string; status: 'active' | 'inactive' },
): Promise<{ changed: boolean }> {
  const run = async (trx: Tx) => {
    await authorize(trx, actor, 'approve_item', {});
    const item = await itemsRepo.getItemById(trx, actor.orgId, input.itemId);
    if (!item) throw gone(`setItemStatus: item ${input.itemId} does not exist.`, 'item');
    if (item.status === 'merged') {
      const S = 'This item was merged into another, so it cannot be retired or restored.';
      throw refuse(S, S);
    }
    if (item.status === input.status) return { changed: false };
    if (input.status === 'inactive') {
      // T-401 S5 (I27): a menu stock rule still depletes this item; retiring it would break that store's usage. (T-685: the menu rules are the only usage source.)
      const { activeMenuRules } = await itemsRepo.retireReadout(trx, actor.orgId, input.itemId);
      if (activeMenuRules > 0) {
        throw refuse(
          `setItemStatus: item ${input.itemId} is named by ${activeMenuRules} menu depletion rule(s).`,
          'A menu stock rule still uses this item. Change the menu rule before retiring it.',
        );
      }
    }
    await itemsRepo.updateItem(trx, actor.orgId, input.itemId, { status: input.status });
    await auditLogRepo.append(trx, actor.orgId, {
      actorPersonId: actor.personId,
      action: input.status === 'inactive' ? 'retire_item' : 'restore_item',
      storeId: null,
      entityId: input.itemId,
      before: { status: item.status },
      after: { status: input.status },
      source: 'web',
    });
    return { changed: true };
  };
  return run(tx);
}

// -------------------------------------------------------------------------------------
// Invoice lines — the rules a line must satisfy before it becomes a price observation
// -------------------------------------------------------------------------------------

export interface InvoiceLineDraft {
  itemId: string;
  description?: string | null;
  quantity: string;
  purchaseUnit: PurchaseUnit;
  /** purchase_unit → the item's base unit. 1 when they are the same unit. */
  conversionFactor: string;
  /** Per PURCHASE unit, as the supplier billed it. */
  unitPrice: string;
  lineTotal: string;
}

/**
 * T-367 S3 (DEF-420) — `quantity × unit price`, in whole centavos, rounded HALF-UP once. Both inputs are
 * exact decimal strings (quantity ≤ 3 dp from `parseQuantityInput`, price ≤ 4 dp from
 * `parseFourDecimalCost`), so the product is an integer in 10⁻⁷ peso and the only rounding is the final
 * ÷10⁵ — no float anywhere (bible §2.5). Half-up is on the absolute value (away from zero), the same
 * convention as `multiply` in `@shareat/core/money`.
 */
function lineCentavos(quantity: Quantity, unitPrice: Decimal<'14,4'>): bigint {
  const negative = unitPrice.startsWith('-');
  const [whole = '', frac = ''] = (negative ? unitPrice.slice(1) : unitPrice).split('.');
  const abs4 = BigInt(whole || '0') * 10000n + BigInt(frac.padEnd(4, '0'));
  const tenThousandths = negative ? -abs4 : abs4;
  // T-371 G3: both parts arrive minted (`parseQuantityInput`, `parseFourDecimalCost`) — no brand is asserted here.
  const product = toThousandths(quantity) * tenThousandths;
  const abs = product < 0n ? -product : product;
  const rounded = (abs + 50000n) / 100000n;
  return product < 0n ? -rounded : rounded;
}

/**
 * T-371 (DEF-382) — what `Number(raw)` made of a conversion factor, decided EXACTLY: is it above zero, and is it 1 to
 * within 10⁻⁹ (the old `Math.abs(factor - 1) > 1e-9`). Text in the decimal-literal shape `Number()` reads (optional sign,
 * digits with an optional point, an optional exponent) is read as `digits × 10^exp` in bigint; anything else — blank,
 * `1,5`, `abc` — is what `Number()` made `NaN` or `0`, so neither positive nor one. The format check that follows still
 * refuses every non-plain shape, so this widens nothing that is saved.
 */
function factorValue(text: string): { positive: boolean; one: boolean } {
  const m = /^([+-]?)(\d+\.?\d*|\.\d+)(?:e([+-]?\d+))?$/i.exec(text.trim());
  if (!m) return { positive: false, one: false };
  const [int = '', frac = ''] = (m[2] ?? '').split('.');
  const digitText = `${int}${frac}`.replace(/^0+/, '');
  if (digitText === '') return { positive: false, one: false }; // zero, whatever its exponent
  if (m[1] === '-') return { positive: false, one: false };
  // value = digits × 10^exp
  const digits = BigInt(digitText);
  const exp = BigInt(m[3] ?? '0') - BigInt(frac.length);
  // value ∈ [10^(len−1+exp), 10^(len+exp)): far from 1 at either end, decided before any big power is built.
  const magnitude = BigInt(digitText.length) + exp;
  if (magnitude > 2n || magnitude < -1n) return { positive: true, one: false };
  const k = exp < -9n ? -exp : 9n; // a scale at which both the value and the 10⁻⁹ tolerance are integers
  const scaled = digits * 10n ** (exp + k);
  const unity = 10n ** k;
  const diff = scaled > unity ? scaled - unity : unity - scaled;
  return { positive: true, one: diff <= 10n ** (k - 9n) };
}

/** ₱ text for a centavo count that may sit outside `numeric(14,2)` — a mismatch sentence must still be
 *  readable then, which `fromCentavos` (it throws past the column's range) would not allow. */
function pesos(centavos: bigint): string {
  const abs = centavos < 0n ? -centavos : centavos;
  return `${centavos < 0n ? '-' : ''}${abs / 100n}.${(abs % 100n).toString().padStart(2, '0')}`;
}

/** T-379 S3b (DEF-568) — `pesos` with the whole-peso part grouped in thousands, for the refusal SENTENCES only.
 *  ⛔ `lineTotalFromParts` keeps the ungrouped `pesos`: its result is a `Money` string a column parses. */
function groupedPesos(centavos: bigint): string {
  return groupWhole(pesos(centavos));
}

/** Groups the whole-peso digits of a plain decimal; the decimals are left exactly as typed (a unit price keeps its 4). */
function groupWhole(text: string): string {
  const neg = text.startsWith('-');
  const [whole = '', frac] = (neg ? text.slice(1) : text).split('.');
  return `${neg ? '-' : ''}${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}${frac === undefined ? '' : `.${frac}`}`;
}

/**
 * ⭐ T-367 S3 (DEF-420) — a line's total from its parts, as the `Money` string `validateInvoiceLines` demands:
 * the SAME half-up centavo rounding it compares against, so a form that computes the total for the person
 * (`setInvoiceLinesAction`) can never hand the domain a figure the domain then disagrees with. ⛔ There is
 * no second rounding anywhere — a float `(q * p).toFixed(2)` gave 1.25 for 1 × 1.2550 where this gives 1.26.
 *
 * Total on purpose: parts that do not parse return `''`, and a product past `numeric(14,2)` is returned as the
 * digits it is. The caller runs BEFORE `authorize` and the item checks, so a refusal here would reorder them
 * (T-364's authorize-first rule); `validateInvoiceLines` parses the same parts first and says what is wrong
 * with its own written sentence, and refuses an out-of-range total with the parser's "too large".
 */
export function lineTotalFromParts(quantity: string, unitPrice: string): string {
  let centavos: bigint;
  try {
    centavos = lineCentavos(
      parseQuantityInput(quantity, 'lineTotalFromParts: quantity', 'The quantity'),
      parseFourDecimalCost(unitPrice, 'lineTotalFromParts: unit price', 'The unit price'),
    );
  } catch {
    return '';
  }
  return pesos(centavos);
}

/**
 * ⭐ Validates a set of lines against the invoice they belong to, and returns them numbered.
 *
 * Three rules, each of which exists because of something real:
 *
 * 1. **A line's parts must make its total.** A line whose arithmetic does not close is a typo,
 *    and a typo that gets stored becomes a price observation nobody can distinguish from a real
 *    one. (Also a DB CHECK — this is the readable error.)
 * 2. **`purchaseUnit === baseUnit` ⟹ `conversionFactor === 1`.** v1 has **7 items with
 *    `pack→pack` and 1 with `box→box` at a factor ≠ 1**, which is meaningless: a conversion
 *    between identical units is either 1 or a data error. Industry guidance says flag impossible
 *    conversions; this refuses them instead.
 * 3. **Lines, when present, sum to the header** to the centavo, exactly. Lines are OPTIONAL — a
 *    utility bill has none — but a partial set that silently disagreed with the total would be worse than
 *    none, because it looks like detail.
 *
 * ⭐ T-367 S3 (DEF-420): rules 1 and 3 compare integer CENTAVOS, never floats and never a tolerance. A
 * line is `quantity × unit price` rounded half-up to the centavo once and must EQUAL its stated total;
 * the stated totals are summed in centavos and must EQUAL the invoice total. Before this a ₱0.01 epsilon
 * on `Number`s let a set that was a whole centavo off (900.01 against 900.00) through.
 */
export async function validateInvoiceLines(
  trx: Tx,
  orgId: string,
  lines: InvoiceLineDraft[],
  invoiceTotal: string,
  /** ⭐ T-149: purchasability is resolved AT THIS STORE. Lipa makes the bulgogi sauce it sells;
   *  another branch buys it in, and the same item is legitimately both. */
  storeId?: string,
): Promise<InvoiceLineInput[]> {
  if (lines.length === 0) return [];

  // T-367 S3 (DEF-420): the invoice total is parsed FIRST, so a bad one is the parser's sentence and the exact
  // centavo comparison at the end can never see a non-number.
  const invoiceCentavos = toCentavos(
    parseMoneyInput(invoiceTotal, 'validateInvoiceLines: the invoice total', 'The invoice total'),
  );
  let sumCentavos = 0n;
  const out: InvoiceLineInput[] = [];

  for (const [i, l] of lines.entries()) {
    const item = await itemsRepo.getItemById(trx, orgId, l.itemId);
    if (!item) throw refuse(`validateInvoiceLines: line ${i + 1} names item ${l.itemId}, which does not exist.`, `Line ${i + 1} names an item that could not be found.`);
    if (item.status !== 'active') {
      throw refuse(
        `validateInvoiceLines: line ${i + 1} names ${item.name}, which is inactive.`,
        notActiveItemSentence(item.status, 'bought or received', `Line ${i + 1}`),
      );
    }
    // ⭐ T-149. A supplier billing us for something we MAKE means either the item is wrong or the
    // flag is — both worth stopping before it becomes a price observation. Resolved at the
    // invoice's own store when one is known, because the answer genuinely differs by branch.
    const resolved = storeId ? await itemsRepo.sellabilityAt(trx, orgId, l.itemId, storeId) : undefined;
    const purchasableHere = resolved ? resolved.isPurchasable : item.isPurchasable;
    if (!purchasableHere) {
      throw refuse(
        `validateInvoiceLines: line ${i + 1} names ${item.name}, which this store does not buy — ` +
          'it is made here, not purchased. Either the wrong item was picked, or this store should ' +
          'be marked as buying it.',
        `Line ${i + 1} names ${item.name}, which this store does not buy — it is made here, not purchased. Either the wrong item was picked, or this store should be marked as buying it.`,
      );
    }

    // S5.5w item 3 — routes the quantity through the shared parser first, so a comma/malformed
    // string names itself instead of failing the plain `!(qty > 0)` guard below as a bare NaN.
    const quantityText = parseQuantityInput(
      l.quantity,
      `validateInvoiceLines: line ${i + 1}'s quantity`,
      `Line ${i + 1}'s quantity`,
    );
    const price = Number(l.unitPrice);
    // T-371 (DEF-382) — the factor's value is read EXACTLY (`factorValue`, scaled bigint), never through `Number()`, so no
    // `NaN` can slip a comparison: text that is no number at all is "not above zero", exactly as `!(NaN > 0)` made it.
    const factor = factorValue(l.conversionFactor);

    if (!isPositiveQuantity(quantityText)) {
      throw refuse(`validateInvoiceLines: line ${i + 1} (${item.name}) needs a quantity above zero.`, `Line ${i + 1} (${item.name}) needs a quantity above zero.`);
    }
    if (!factor.positive) throw refuse(`validateInvoiceLines: line ${i + 1} (${item.name}) needs a conversion factor above zero.`, `Line ${i + 1} (${item.name}) needs a conversion factor above zero.`);
    // S5.5w Amendment A1 item 2 — moved before the format/magnitude checks below: a same-unit line
    // demands factor === 1 regardless of what shape the typed value takes, so a malformed factor on
    // a same-unit line gets the "must be 1" sentence, not the six-decimal/too-large one.
    if (l.purchaseUnit === item.baseUnit && !factor.one) {
      // ⚠️ S5.5w Amendment A1 (orchestrator) — now fronts the format/magnitude checks below, so a
      // malformed factor on a same-unit line reaches this branch too; it must be presentable.
      // userMessage is byte-identical to the raw (minus the function-name prefix) — the sentence a
      // manager already saw via errorMessage()'s fallback strip stays exactly what they see now.
      throw refuse(
        `validateInvoiceLines: line ${i + 1} (${item.name}) is billed in ${l.purchaseUnit}, which is ` +
          `already the item's own unit — the conversion factor must be 1, not ${l.conversionFactor}.`,
        `line ${i + 1} (${item.name}) is billed in ${l.purchaseUnit}, which is already the item's own ` +
          `unit — the conversion factor must be 1, not ${l.conversionFactor}.`,
      );
    }
    // S5.5t Amendment A2 (revision 1b, auditor edit) — the `factor > 0` guard above still runs
    // first, so a blank or zero value never reaches this check. The format check must not narrow
    // what was already accepted (".5", "1." stay valid) — only the fraction length and
    // non-plain-decimal shapes (exponent notation, or no digit at all) are refused. Magnitude is
    // checked on the parsed VALUE, never the digit run, so a zero-padded "000000001" still saves as 1.
    const raw = l.conversionFactor.trim();
    const formatMatch = raw.match(/^(?=.*\d)(\d*)(?:\.(\d*))?$/);
    if (!formatMatch) {
      throw refuse(
        `validateInvoiceLines: line ${i + 1} conversion factor ${JSON.stringify(raw)} is not a plain decimal`,
        `Line ${i + 1} (${item.name}) — "${raw}" is not a valid conversion factor. Use a number above zero with up to six decimal places.`,
      );
    }
    if ((formatMatch[2] ?? '').length > 6) {
      throw refuse(
        `validateInvoiceLines: line ${i + 1} conversion factor ${JSON.stringify(raw)} has more than six decimal places`,
        `Line ${i + 1} (${item.name}) — "${raw}" is not a valid conversion factor. Use a number above zero with up to six decimal places.`,
      );
    }
    // T-371 R2 — minted at `conversion_factor`'s (14,6) shape, the column it is written to. The format check above has
    // already passed, so `decimal()` refuses only a value of 10^8 or more (RangeError) — the same boundary as the old
    // `factor >= 100000000`, decided exactly. ".5" and "1." (accepted above) are canonicalised first.
    const [factorWhole = '', factorFrac = ''] = raw.split('.');
    const factorText = `${factorWhole || '0'}${factorFrac ? `.${factorFrac}` : ''}`;
    let conversionFactor: Decimal<'14,6'>;
    try {
      conversionFactor = decimal(factorText, '14,6');
    } catch {
      throw refuse(
        `validateInvoiceLines: line ${i + 1} conversion factor ${JSON.stringify(raw)} is too large: ${factorText.replace(/^0+(?=\d)/, '')}`,
        `Line ${i + 1} (${item.name}) — "${raw}" is too large for a conversion factor. Use a number below 100000000.`,
      );
    }
    // T-340/DEF-393 — price checked before total, so a typed `abc` unit price is what the app
    // path quotes, not the `NaN` computed from it (T-328 §4c). `Number.isFinite`, not a `>= 0`
    // comparison — that would add an out-of-scope negativity rule (money-positivity-guard shape).
    if (!Number.isFinite(price)) {
      throw refuse(
        `validateInvoiceLines: line ${i + 1} (${item.name}) — the unit price "${l.unitPrice}" is not a number.`,
        `Line ${i + 1} (${item.name})'s unit price — "${l.unitPrice}" is not a number.`,
      );
    }
    // T-351 / DEF-480 — shape and precision via the shared cost parser (`parseFourDecimalCost`),
    // which never compares the value against zero (the money-positivity census, `NUMBER_CMP`) and
    // refuses more than four decimals. That makes `quantity × price` in the action byte-for-byte
    // the string that is stored, so the action needs no parse of its own.
    const unitPrice = parseFourDecimalCost(
      l.unitPrice,
      `validateInvoiceLines: line ${i + 1} (${item.name})'s unit price`,
      `Line ${i + 1} (${item.name})'s unit price`,
    );
    // T-367 S3 (DEF-420): the stated line total is parsed as money, exactly. Not a plain decimal at all keeps
    // the sentence it always had (now a written refusal, not a bare Error); a decimal the column cannot hold
    // (3 places, too large) gets the parser's own.
    if (!/^-?(\d+(\.\d*)?|\.\d+)$/.test(l.lineTotal.trim())) {
      throw refuse(
        `validateInvoiceLines: line ${i + 1} (${item.name}) — the line total "${l.lineTotal}" is not a number.`,
        `Line ${i + 1} (${item.name}) — the line total "${l.lineTotal}" is not a number.`,
      );
    }
    const lineTotal = parseMoneyInput(l.lineTotal, `validateInvoiceLines: line ${i + 1}'s total`, `Line ${i + 1}'s total`);
    // The arithmetic itself, exactly, in centavos.
    const totalCentavos = toCentavos(lineTotal);
    const computedCentavos = lineCentavos(quantityText, unitPrice);
    if (totalCentavos !== computedCentavos) {
      throw refuse(
        `validateInvoiceLines: line ${i + 1} (${item.name}) does not add up — ${l.quantity} × ` +
          `₱${groupWhole(l.unitPrice.trim())} is ₱${groupedPesos(computedCentavos)}, not ₱${groupedPesos(totalCentavos)}.`,
        `Line ${i + 1} (${item.name}) does not add up — ${l.quantity} × ` +
          `₱${groupWhole(l.unitPrice.trim())} is ₱${groupedPesos(computedCentavos)}, not ₱${groupedPesos(totalCentavos)}.`,
      );
    }
    sumCentavos += totalCentavos;
    out.push({
      lineNo: i + 1,
      itemId: l.itemId,
      description: l.description?.trim() || null,
      // T-367 S3 — the NORMALISED figures (the parsed quantity text, the `Money` string), not the box text.
      quantity: quantityText,
      purchaseUnit: l.purchaseUnit,
      // S5.5w Amendment A1 item 3 — store the TRIMMED factor, not the raw box text (`' 2 '` saves
      // `2.000000`, not a value with stray whitespace reaching the column). T-371: now the (14,6)-minted figure.
      conversionFactor,
      // T-351 / DEF-480 — the PARSED, trimmed string (`parseFourDecimalCost`'s return), not the raw
      // box text: `quantity × price` downstream (`ap/actions.ts`) then uses the exact string stored.
      unitPrice,
      lineTotal,
    });
  }

  // T-367 S3 (DEF-420) — exact, in centavos: no epsilon, no float.
  if (sumCentavos !== invoiceCentavos) {
    throw refuse(
      `validateInvoiceLines: the lines total ₱${groupedPesos(sumCentavos)}, but the goods on this bill come to ` +
        `₱${groupedPesos(invoiceCentavos)}. Either the lines are incomplete or the total is wrong — both are worth ` +
        'fixing before this becomes a price everyone trusts.',
      `The lines total ₱${groupedPesos(sumCentavos)}, but the goods on this bill come to ₱${groupedPesos(invoiceCentavos)}. Either the lines are incomplete or ` +
        'the total is wrong — both are worth fixing before this becomes a price everyone trusts.',
    );
  }

  return out;
}

// -------------------------------------------------------------------------------------
// The supplier-item catalogue — T-147
// -------------------------------------------------------------------------------------

/**
 * ⭐ Declare that a supplier *could* sell us an item, before any invoice proves it.
 *
 * ⛔ There is no matching "record that they DID sell it" verb, and that is the design: an
 * observed link is derived from `supplier_invoice_lines` at read time, so recording an invoice
 * already creates it. Nothing to call, nothing to forget to call, nothing to drift.
 */
export async function declareSupplierItem(
  tx: Tx,
  actor: Actor,
  input: { supplierId: string; itemId: string; notes?: string | null },
): Promise<{ id: string }> {
  const run = async (trx: Tx) => {
    await authorize(trx, actor, 'manage_items', {});
    const item = await itemsRepo.getItemById(trx, actor.orgId, input.itemId);
    if (!item) throw gone(`declareSupplierItem: item ${input.itemId} does not exist.`, 'item');
    if (item.status !== 'active') {
      throw refuse(
        `declareSupplierItem: ${item.name} is inactive.`,
        notActiveItemSentence(item.status, 'bought from a supplier'),
      );
    }
    return itemsRepo.insertSupplierItem(trx, {
      orgId: actor.orgId,
      supplierId: input.supplierId,
      itemId: input.itemId,
      notes: input.notes?.trim() || null,
      createdBy: actor.personId,
    });
  };
  return run(tx);
}

/**
 * Withdraw a declaration.
 *
 * ⛔ **It cannot reach an observed link, structurally rather than by a check** — an observation is
 * not a row, so there is nothing for DELETE to find. "You cannot un-buy something" needed a guard
 * in the first draft of this design; deriving the observed half removed the need for one.
 */
export async function undeclareSupplierItem(
  tx: Tx,
  actor: Actor,
  input: { supplierId: string; itemId: string },
): Promise<{ removed: boolean }> {
  const run = async (trx: Tx) => {
    await authorize(trx, actor, 'manage_items', {});
    const removed = await itemsRepo.deleteSupplierItem(trx, actor.orgId, input.supplierId, input.itemId);
    return { removed };
  };
  return run(tx);
}

// -------------------------------------------------------------------------------------
// ⭐ T-148 — governance: request, approve, merge
// -------------------------------------------------------------------------------------

/** Renders the similarity hits as one sentence a human can act on. */
function warningFrom(similar: SimilarItem[], alsoListed: ReadonlySet<string> = new Set()): string | null {
  if (similar.length === 0) return null;
  // An item that the same-stem sentence already names is not named twice: here it is only its code and score.
  return (
    'Possible duplicate of ' +
    similar
      .map((s) =>
        alsoListed.has(s.id)
          ? `${s.code} (per ${s.baseUnit}, ${Math.round(s.similarity * 100)}% alike)`
          : `"${s.name}" (${s.code}, per ${s.baseUnit}, ${Math.round(s.similarity * 100)}% alike)`,
      )
      .join('; ')
  );
}

/** T-386 R6: the same-stem items as one sentence ("Same code letters as: CHWN-001 Chicken wings (active)"), or null. */
function sameStemWarning(sameStem: { code: string; name: string; status: string }[]): string | null {
  if (sameStem.length === 0) return null;
  return 'Same code letters as: ' + sameStem.map((s) => `${s.code} ${s.name} (${s.status})`).join(', ');
}

export interface RequestItemInput {
  name: string;
  kind: ItemKind;
  baseUnit: BaseUnit;
  reason?: string | null;
  /** ⭐ T-443 R1. Optional: the top-level item this is a size/variation of (`Kimchi` for `Kimchi 250g`). */
  variantOfItemId?: string | null;
  /** ⭐ T-378 R7 (DEF-599). Omitted means the DB default: purchasable, sold to nobody. */
  isPurchasable?: boolean;
  sellableRetail?: boolean;
  sellableWholesale?: boolean;
  /** ⭐ T-502 S1. What this will be bought under; carried to the item at approval (the approver may change it). Optional at request time, required at approval for a purchasable item. */
  expenseCategoryId?: string | null;
  /** ⭐ T-502 section 11. Optional at request time; must belong to `expenseCategoryId`. */
  expenseSubcategoryId?: string | null;
}

export interface RequestItemResult {
  requestId: string;
  /** Shown to the requester now AND frozen on the request for the approver later. */
  similarWarning: string | null;
  similar: SimilarItem[];
}

/**
 * Ask for an item. Manager and admin may ask; an admin decides (T-502 S2, `approve_item_request`).
 *
 * ⚠️ The similarity check WARNS and never blocks — `Coke 1.5` and `Coke 15` are 55% alike and
 * are genuinely different products. Blocking on that would make the catalogue unusable; showing it
 * to two people, the requester and then the approver, is what actually prevents the duplicate.
 */
export async function requestItem(
  tx: Tx,
  actor: Actor,
  input: RequestItemInput,
): Promise<RequestItemResult> {
  const run = async (trx: Tx) => {
    await authorize(trx, actor, 'manage_items', {});
    assertFieldRules(ITEMS_REQUEST_RULES, { name: input.name, kind: input.kind, baseUnit: input.baseUnit });
    const name = normaliseItemName(input.name);
    if (!name) throw refuse('requestItem: an item needs a name people will recognise.', 'An item needs a name people will recognise.');
    // T-443 R4 (guard 1): refuse a name an item already has, and a name someone has already asked for.
    await assertItemNameFree(trx, actor.orgId, name);
    const open = await itemsRepo.findOpenRequestByName(trx, actor.orgId, name);
    if (open) {
      throw refuse(
        `item request already open: ${open.id}`,
        openItemRequestSentence(open),
      );
    }
    if (input.variantOfItemId) await assertCanBeVariationOf(trx, actor.orgId, input.variantOfItemId, { kind: input.kind });
    assertServiceShape(input.kind, input.baseUnit, input);
    if (input.expenseCategoryId) await assertUsableExpenseCategory(trx, actor.orgId, input.expenseCategoryId);
    if (input.expenseSubcategoryId) await assertUsableSubcategory(trx, actor.orgId, input.expenseSubcategoryId, input.expenseCategoryId || null);
    // T-386 R6: a request takes NO code (I3). It stores a frozen preview - the next code at this moment, a preview and not a
    // promise: approval allocates. Nothing is locked or written to the counters here.
    const stem = requireItemCodeStem(name);
    const last = await itemCodesRepo.peekItemCodeStem(trx, actor.orgId, stem);
    const code = last >= 999 ? `${stem}-???` : formatItemCode(stem, last + 1);

    const similar = await itemsRepo.findSimilarItems(trx, actor.orgId, name);
    const sameStem = await itemCodesRepo.itemsSharingStem(trx, actor.orgId, stem);
    const similarWarning = [warningFrom(similar, new Set(sameStem.map((s) => s.id))), sameStemWarning(sameStem)].filter((w): w is string => w !== null).join('; ') || null;

    const { id } = await itemsRepo.insertItemRequest(trx, {
      orgId: actor.orgId,
      name,
      code,
      kind: input.kind,
      baseUnit: input.baseUnit,
      isPurchasable: input.isPurchasable,
      sellableRetail: input.sellableRetail,
      sellableWholesale: input.sellableWholesale,
      reason: input.reason?.trim() || null,
      variantOfItemId: input.variantOfItemId || null,
      expenseCategoryId: input.expenseCategoryId || null,
      expenseSubcategoryId: input.expenseSubcategoryId || null,
      similarWarning,
      requestedBy: actor.personId,
    });
    return { requestId: id, similarWarning, similar };
  };
  return run(tx);
}

/**
 * ⭐ T-502 S2 (R1, R2). An ADMIN approves (`approve_item_request`; Ian 31 Oct, 2A, superseding the 2026-08-28 super-admin-only rule).
 * The person who asked cannot approve their own request unless they hold super-admin authority (Ian alone in a one-admin org).
 * Approving MINTS the item in the same transaction, so an approved request that produced nothing cannot exist — the database
 * refuses that shape outright. A purchasable item needs an expense category by now (the request's, or one chosen here).
 */
export async function approveItemRequest(
  tx: Tx,
  actor: Actor,
  input: {
    requestId: string;
    note?: string | null;
    /** ⭐ T-386 R7. A super-admin's override code. Absent or blank: allocated from the request's name at approval. */
    code?: string;
    /** ⭐ T-378 R5/REV-11. `undefined` falls back to the request's (`??`); a blank string is NOT absent and the CHECK refuses it. */
    baseUnit?: BaseUnit;
    isPurchasable?: boolean;
    sellableRetail?: boolean;
    sellableWholesale?: boolean;
    /** ⭐ T-443 R1. `undefined` keeps the request's choice; `null` clears it; an id sets it (the approver may change it). */
    variantOfItemId?: string | null;
    /** ⭐ T-502 S1. `undefined` keeps the request's category; an id sets it (the approver may change it). */
    expenseCategoryId?: string | null;
    /** ⭐ T-502 section 11. `undefined` keeps the request's (only while it still belongs to the chosen category); required when the category has an active one. */
    expenseSubcategoryId?: string | null;
  },
): Promise<{ itemId: string; code: string }> {
  const run = async (trx: Tx) => {
    await authorize(trx, actor, 'approve_item_request', {});
    assertFieldRules(ITEMS_APPROVE_RULES, { code: input.code, baseUnit: input.baseUnit });
    const req = await itemsRepo.getItemRequestById(trx, actor.orgId, input.requestId);
    if (!req) throw gone(`approveItemRequest: request ${input.requestId} does not exist.`, 'item request');
    if (req.status !== 'requested') {
      throw refuse(`approveItemRequest: request is already ${req.status}.`, `This request is already ${req.status}.`);
    }
    // T-502 R1: nobody approves what they asked for, unless they hold super-admin authority.
    if (req.requestedBy === actor.personId && !(await isSuperAdminAuthority(trx, actor))) {
      const s = 'Someone else must approve an item you asked for.';
      throw refuse(s, s);
    }
    // T-443 R5 (guard 2): the name may have been taken since the request was made. Refuse BEFORE a code is allocated (no number is
    // burned) and leave the request `requested` - the approver rejects it with a note.
    await assertItemNameFree(trx, actor.orgId, req.name);
    const variantOf = input.variantOfItemId === undefined ? req.variantOfItemId : input.variantOfItemId;
    if (variantOf) await assertCanBeVariationOf(trx, actor.orgId, variantOf, { kind: req.kind });
    const isPurchasable = input.isPurchasable ?? req.isPurchasable;
    const sellableRetail = input.sellableRetail ?? req.sellableRetail;
    const sellableWholesale = input.sellableWholesale ?? req.sellableWholesale;
    const baseUnit = input.baseUnit ?? req.baseUnit;
    assertServiceShape(req.kind, baseUnit, { isPurchasable, sellableRetail, sellableWholesale });
    // T-502 S1/S2: a purchasable item (a service always is) needs the expense category it is bought under, so its spending is visible.
    const expenseCategoryId = input.expenseCategoryId === undefined ? req.expenseCategoryId : input.expenseCategoryId;
    if (isPurchasable && !expenseCategoryId) {
      const s = 'Pick an expense category for this item before approving it, so what it costs shows up under the right heading.';
      throw refuse(`approveItemRequest: request ${req.id} has no expense category`, s);
    }
    if (expenseCategoryId) await assertUsableExpenseCategory(trx, actor.orgId, expenseCategoryId);
    // T-502 section 11: the request's sub-category survives only while it is still under the chosen category (the approver may switch category).
    let expenseSubcategoryId: string | null;
    if (input.expenseSubcategoryId !== undefined) expenseSubcategoryId = input.expenseSubcategoryId;
    else if (req.expenseSubcategoryId) {
      const kept = await expensesRepo.getSubcategoryById(trx, actor.orgId, req.expenseSubcategoryId);
      expenseSubcategoryId = kept && kept.isActive && kept.categoryId === (expenseCategoryId ?? null) ? kept.id : null;
    } else expenseSubcategoryId = null;
    if (expenseSubcategoryId) await assertUsableSubcategory(trx, actor.orgId, expenseSubcategoryId, expenseCategoryId ?? null);
    await requireSubcategoryWhenOffered(trx, actor.orgId, expenseCategoryId ?? null, expenseSubcategoryId);
    // T-386 R5: the code is allocated HERE, never copied from the request (its stored code is only the requester's preview).
    const stem = requireItemCodeStem(req.name);
    const typed = (input.code ?? '').trim();
    const code = typed
      ? await validateItemCodeOverride(trx, actor.orgId, typed)
      : await allocateItemCode(trx, actor.orgId, stem);
    const { id: itemId } = await itemsRepo.insertItem(trx, {
      orgId: actor.orgId,
      code,
      name: req.name,
      kind: req.kind,
      baseUnit,
      notes: `Approved from item request ${req.id}.`,
      createdBy: actor.personId,
      isPurchasable,
      sellableRetail,
      sellableWholesale,
      variantOfItemId: variantOf ?? null,
      expenseCategoryId: expenseCategoryId ?? null,
      expenseSubcategoryId,
    });
    await itemsRepo.decideItemRequest(trx, actor.orgId, req.id, {
      status: 'approved',
      decidedBy: actor.personId,
      decisionNote: input.note?.trim() || null,
      createdItemId: itemId,
    });
    return { itemId, code };
  };
  return run(tx);
}

export interface ItemCodeSuggestion {
  stem: string | null;
  /** The next free code, or the item's own code with `forItemId`; null when the name has no stem or the stem is full. */
  code: string | null;
  full: boolean;
  sameStem: { id: string; code: string; name: string; status: ItemStatus }[];
}

/**
 * ⭐ T-386 R9. The live suggestion the item form shows while a name is typed. Read-only (I6): never creates a counter row,
 * never locks. `forItemId` is the item being renamed: its own code is returned when it is of the shape with that stem, and it is
 * left out of the same-stem list.
 */
export async function suggestItemCode(
  tx: Tx,
  actor: Actor,
  input: { name: string; forItemId?: string },
): Promise<ItemCodeSuggestion> {
  const run = async (trx: Tx): Promise<ItemCodeSuggestion> => {
    await authorize(trx, actor, 'manage_items', {});
    const stem = itemCodeStem(input.name);
    if (stem === null) return { stem: null, code: null, full: false, sameStem: [] };
    const sameStem = await itemCodesRepo.itemsSharingStem(trx, actor.orgId, stem, { excludeItemId: input.forItemId });
    if (input.forItemId) {
      const own = await itemsRepo.getItemById(trx, actor.orgId, input.forItemId);
      if (own && parseItemCode(own.code)?.stem === stem) return { stem, code: own.code, full: false, sameStem };
    }
    const last = await itemCodesRepo.peekItemCodeStem(trx, actor.orgId, stem);
    if (last >= 999) return { stem, code: null, full: true, sameStem };
    return { stem, code: formatItemCode(stem, last + 1), full: false, sameStem };
  };
  return run(tx);
}

export async function rejectItemRequest(
  tx: Tx,
  actor: Actor,
  input: { requestId: string; note: string },
): Promise<void> {
  const run = async (trx: Tx) => {
    await authorize(trx, actor, 'approve_item_request', {}); // T-502 S2: any admin decides a request
    const note = input.note.trim();
    // A rejection with no reason teaches the requester nothing, and they will simply ask again.
    if (!note) throw refuse('rejectItemRequest: say why, so the requester knows what to do instead.', 'Say why, so the requester knows what to do instead.');
    await itemsRepo.decideItemRequest(trx, actor.orgId, input.requestId, {
      status: 'rejected',
      decidedBy: actor.personId,
      decisionNote: note,
      createdItemId: null,
    });
  };
  return run(tx);
}

/**
 * ⭐ Merge a duplicate into the item it should have been.
 *
 * ⛔ Super-admin only, and irreversible in practice: every invoice line, price-list rate and
 * supplier link that named the loser now names the winner, and the two histories become one.
 *
 * ⚠️ The loser's row SURVIVES, marked `merged` and pointing at the winner. Deleting it would
 * break the FKs that make the repoint safe, and would erase the fact that the duplicate ever
 * existed — the first thing someone investigating a price anomaly needs to see.
 */
export async function mergeItems(
  tx: Tx,
  actor: Actor,
  input: { loserId: string; winnerId: string },
): Promise<MergeReport> {
  const run = async (trx: Tx) => {
    await authorize(trx, actor, 'approve_item', {});
    if (input.loserId === input.winnerId) throw refuse('mergeItems: an item cannot merge into itself.', 'An item cannot merge into itself.');

    const loser = await itemsRepo.getItemById(trx, actor.orgId, input.loserId);
    const winner = await itemsRepo.getItemById(trx, actor.orgId, input.winnerId);
    if (!loser) throw gone(`mergeItems: item ${input.loserId} does not exist.`, 'item');
    if (!winner) throw gone(`mergeItems: item ${input.winnerId} does not exist.`, 'item');
    if (loser.status === 'merged') throw refuse(`mergeItems: ${loser.name} is already merged.`, `${loser.name} is already merged.`);
    if (winner.status === 'merged') {
      throw refuse(`mergeItems: ${winner.name} is itself merged — merge into the surviving item.`, `${winner.name} is itself merged — merge into the surviving item.`);
    }
    // T-502 A5: a service has no stock, so merging it with a stocked item would silently give history to the wrong kind of thing.
    if ((loser.kind === 'service') !== (winner.kind === 'service')) {
      const s = 'A service can only be merged into another service.';
      throw refuse(`mergeItems: ${loser.id} and ${winner.id} differ across the service line`, s);
    }
    // T-443 R1: a family header cannot be merged away while it still has variations (they would point at a merged parent).
    // A variation MAY be merged; merging into a winner keeps the winner's own parent.
    if ((await itemsRepo.countVariationsOf(trx, actor.orgId, loser.id)) > 0) {
      const s = `"${loser.name}" has variations, so it cannot be merged into another item. Move or detach its variations first.`;
      throw refuse(`mergeItems: ${loser.id} has variations`, s);
    }
    // ⛔ Different base units means these are not the same thing, or one of them is wrong. Either
    // way, merging would silently reinterpret every past price: in v1's real data `Bean sprout` is
    // kg and `Beans Sprout` is pcs, and combining those turns the ratio into a number with no
    // meaning. Refuse, and make someone fix the unit first.
    if (loser.baseUnit !== winner.baseUnit) {
      throw refuse(
        `mergeItems: ${loser.name} is measured in ${loser.baseUnit} and ${winner.name} in ` +
          `${winner.baseUnit}. Fix the unit on one of them first — merging now would make every ` +
          'past price incomparable.',
        `${loser.name} is measured in ${loser.baseUnit} and ${winner.name} in ${winner.baseUnit}. Fix the unit on one of them first — merging now would make every past price incomparable.`,
      );
    }
    const report = await itemsRepo.mergeItemInto(trx, actor.orgId, input.loserId, input.winnerId);
    // T-502 (gap 4): the audit row says what moved and which other names were left behind.
    await auditLogRepo.append(trx, actor.orgId, {
      actorPersonId: actor.personId,
      action: 'item.merged',
      storeId: null,
      entityId: loser.id,
      // T-502 A5: the winner keeps its own expense category; when they differ the loser's is kept here so the decision can be traced.
      before: { loserName: loser.name, loserCode: loser.code, loserExpenseCategoryId: loser.expenseCategoryId ?? null },
      after: { winnerId: winner.id, winnerName: winner.name, winnerExpenseCategoryId: winner.expenseCategoryId ?? null, ...report },
      source: 'web',
    });
    return report;
  };
  return run(tx);
}

/**
 * ⭐ T-443 R1. Make an item a variation of a top-level item, or detach it (`parentId: null`). Super-admin only (`approve_item`):
 * it changes how the catalogue is grouped. The rules live in the database trigger `items_variant_guard`; `assertCanBeVariationOf`
 * mirrors them in words. Takes a transaction, never opens one (T-398 S2). Audited (T-453): `item.variant_set`, appended after the
 * UPDATE and only when something changed.
 */
export async function setItemVariantOf(
  tx: Tx,
  actor: Actor,
  input: { itemId: string; parentId: string | null },
): Promise<{ changed: boolean }> {
  await authorize(tx, actor, 'approve_item', {});
  const item = await itemsRepo.getItemById(tx, actor.orgId, input.itemId);
  if (!item) throw gone(`setItemVariantOf: item ${input.itemId} does not exist.`, 'item');
  if ((item.variantOfItemId ?? null) === input.parentId) return { changed: false };
  if (input.parentId !== null) {
    if (item.status === 'merged') {
      const s = 'This item was merged into another, so it cannot become a variation.';
      throw refuse(`setItemVariantOf: ${item.id} is merged`, s);
    }
    await assertCanBeVariationOf(tx, actor.orgId, input.parentId, { id: item.id, kind: item.kind });
  }
  await itemsRepo.updateItem(tx, actor.orgId, input.itemId, { variantOfItemId: input.parentId });
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'item.variant_set',
    storeId: null,
    entityId: input.itemId,
    before: { variantOfItemId: item.variantOfItemId ?? null },
    after: { variantOfItemId: input.parentId },
    source: 'web',
  });
  return { changed: true };
}

/**
 * ⭐ T-443 R2. "These two look alike and are different items": the pair stops appearing in the look-alike panel. Super-admin only
 * (`approve_item`). The ids are ordered in the repo (the table stores `a < b`); asking twice is a no-op. Undo is `undoDuplicateDismissal`.
 */
export async function dismissDuplicatePair(
  tx: Tx,
  actor: Actor,
  input: { itemAId: string; itemBId: string; note?: string | null },
): Promise<{ dismissalId: string; created: boolean }> {
  await authorize(tx, actor, 'approve_item', {});
  if (input.itemAId === input.itemBId) {
    const s = 'An item cannot be a duplicate of itself.';
    throw refuse(s, s);
  }
  const a = await itemsRepo.getItemById(tx, actor.orgId, input.itemAId);
  const b = await itemsRepo.getItemById(tx, actor.orgId, input.itemBId);
  if (!a) throw gone(`dismissDuplicatePair: item ${input.itemAId} does not exist.`, 'item');
  if (!b) throw gone(`dismissDuplicatePair: item ${input.itemBId} does not exist.`, 'item');
  const { id, created } = await itemsRepo.insertDismissal(tx, {
    orgId: actor.orgId,
    aId: input.itemAId,
    bId: input.itemBId,
    note: input.note?.trim() || null,
    dismissedBy: actor.personId,
  });
  if (created) {
    const [lo, hi] = [input.itemAId.toLowerCase(), input.itemBId.toLowerCase()].sort() as [string, string];
    await auditLogRepo.append(tx, actor.orgId, {
      actorPersonId: actor.personId,
      action: 'item_duplicate.dismissed',
      storeId: null,
      entityId: id,
      before: null,
      after: { itemAId: lo, itemBId: hi, note: input.note?.trim() || null },
      source: 'web',
    });
  }
  return { dismissalId: id, created };
}

/** ⭐ T-443 R2. Undo a dismissal: the pair is asked about again. Super-admin only (`approve_item`). */
export async function undoDuplicateDismissal(
  tx: Tx,
  actor: Actor,
  input: { dismissalId: string },
): Promise<{ removed: boolean }> {
  await authorize(tx, actor, 'approve_item', {});
  const removed = await itemsRepo.deleteDismissal(tx, actor.orgId, input.dismissalId);
  if (!removed) return { removed: false };
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'item_duplicate.dismissal_undone',
    storeId: null,
    entityId: input.dismissalId,
    before: { itemAId: removed.itemAId, itemBId: removed.itemBId, note: removed.note },
    after: null,
    source: 'web',
  });
  return { removed: true };
}

/**
 * ⭐ T-502 S1. Give an item another name people type for it (chili / sili / siling pula). Admin (`approve_item_request`: the same bar as
 * deciding a request - the catalogue is kept by admins). Trimmed, inner spaces collapsed. Refused in words when the text is an item
 * name or already another item's other name; the database (`item_aliases_org_alias_key`, `item_aliases_name_guard`) is the backstop.
 * Audited `item_alias.added` after the INSERT.
 */
export async function addItemAlias(
  tx: Tx,
  actor: Actor,
  input: { itemId: string; alias: string },
): Promise<{ aliasId: string }> {
  await authorize(tx, actor, 'approve_item_request', {});
  const item = await itemsRepo.getItemById(tx, actor.orgId, input.itemId);
  if (!item) throw gone(`addItemAlias: item ${input.itemId} does not exist.`, 'item');
  if (item.status === 'merged') {
    const s = 'This item was merged into another, so it cannot take other names. Add the name to the item it was merged into.';
    throw refuse(`addItemAlias: item ${item.id} is merged`, s);
  }
  const alias = normaliseItemName(input.alias);
  if (!alias) {
    const s = 'Type the other name people use for this item.';
    throw refuse('addItemAlias: blank alias', s);
  }
  const asName = await itemsRepo.findItemByName(tx, actor.orgId, alias);
  if (asName) {
    const s = `"${alias}" is already the name of the item "${asName.name}" (${asName.code}). An other-name cannot repeat an official name.`;
    throw refuse(`addItemAlias: alias equals item name ${asName.id}`, s);
  }
  const asAlias = await itemsRepo.findAliasByText(tx, actor.orgId, alias);
  if (asAlias) {
    const s =
      asAlias.itemId === item.id
        ? `"${alias}" is already one of the other names of "${item.name}".`
        : `"${alias}" is already another name for "${asAlias.itemName}" (${asAlias.itemCode}). Each other name can point to only one item.`;
    throw refuse(`addItemAlias: alias already used ${asAlias.id}`, s);
  }
  const { id } = await itemsRepo.insertAlias(tx, { orgId: actor.orgId, itemId: item.id, alias, createdBy: actor.personId });
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'item_alias.added',
    storeId: null,
    entityId: id,
    before: null,
    after: { itemId: item.id, alias },
    source: 'web',
  });
  return { aliasId: id };
}

/** ⭐ T-502 S1. Take an other-name off an item. Admin (`approve_item_request`). Audited `item_alias.removed` after the DELETE; removing twice is a no-op. */
export async function removeItemAlias(tx: Tx, actor: Actor, input: { aliasId: string }): Promise<{ removed: boolean }> {
  await authorize(tx, actor, 'approve_item_request', {});
  const removed = await itemsRepo.deleteAlias(tx, actor.orgId, input.aliasId);
  if (!removed) return { removed: false };
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'item_alias.removed',
    storeId: null,
    entityId: removed.id,
    before: { itemId: removed.itemId, alias: removed.alias },
    after: null,
    source: 'web',
  });
  return { removed: true };
}

/**
 * ⭐ T-502 S1/S2. Set or change the expense category an item is bought under. Admin (`approve_item_request`). The category must be one of
 * this org's and active. A purchasable item cannot be left without one (a service always is purchasable). Audited
 * `item.expense_category_set`, only when something changed.
 */
export async function setItemExpenseCategory(
  tx: Tx,
  actor: Actor,
  input: { itemId: string; expenseCategoryId: string | null; expenseSubcategoryId?: string | null },
): Promise<{ changed: boolean }> {
  await authorize(tx, actor, 'approve_item_request', {});
  const item = await itemsRepo.getItemById(tx, actor.orgId, input.itemId);
  if (!item) throw gone(`setItemExpenseCategory: item ${input.itemId} does not exist.`, 'item');
  const subcategoryId = input.expenseSubcategoryId ?? null;
  if ((item.expenseCategoryId ?? null) === input.expenseCategoryId && (item.expenseSubcategoryId ?? null) === subcategoryId) return { changed: false };
  if (input.expenseCategoryId === null) {
    if (item.isPurchasable) {
      const s = 'An item you buy needs an expense category. Pick another one instead of clearing it.';
      throw refuse(`setItemExpenseCategory: item ${item.id} is purchasable`, s, 'category');
    }
  } else {
    await atField('category', () => assertUsableExpenseCategory(tx, actor.orgId, input.expenseCategoryId as string));
  }
  // T-502 section 11: category and sub-category are set together; the sub-category must belong to the category and is required when one is offered.
  if (subcategoryId) await atField('subcategory', () => assertUsableSubcategory(tx, actor.orgId, subcategoryId, input.expenseCategoryId));
  await atField('subcategory', () => requireSubcategoryWhenOffered(tx, actor.orgId, input.expenseCategoryId, subcategoryId));
  await itemsRepo.updateItem(tx, actor.orgId, input.itemId, { expenseCategoryId: input.expenseCategoryId, expenseSubcategoryId: subcategoryId });
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'item.expense_category_set',
    storeId: null,
    entityId: input.itemId,
    before: { expenseCategoryId: item.expenseCategoryId ?? null, expenseSubcategoryId: item.expenseSubcategoryId ?? null },
    after: { expenseCategoryId: input.expenseCategoryId, expenseSubcategoryId: subcategoryId },
    source: 'web',
  });
  return { changed: true };
}

/** T-728. The shape a barcode may have; the same rule as the database CHECK `items_barcode_shape_check`. */
export const ITEM_BARCODE_RE = /^[0-9A-Za-z.-]{4,64}$/;

/** T-728. Trimmed; blank means "no barcode" (null). */
export function normaliseItemBarcode(raw: string | null | undefined): string | null {
  const b = (raw ?? '').trim();
  return b === '' ? null : b;
}

/**
 * ⭐ T-728 S2. Set, change or clear the maker's barcode of an item (EAN/UPC or any code a supplier prints). `manage_items`, like the other
 * per-item facts (the three flags). Blank clears it. One barcode names one item per organisation, ignoring case: a duplicate is refused in
 * words naming the other item; `items_org_barcode_key` is the backstop for a race. Audited `item.barcode_set`, only when it changed.
 */
export async function setItemBarcode(
  tx: Tx,
  actor: Actor,
  input: { itemId: string; barcode: string | null },
): Promise<{ changed: boolean }> {
  await authorize(tx, actor, 'manage_items', {});
  const item = await itemsRepo.getItemById(tx, actor.orgId, input.itemId);
  if (!item) throw gone(`setItemBarcode: item ${input.itemId} does not exist.`, 'item');
  const barcode = normaliseItemBarcode(input.barcode);
  if ((item.barcode ?? null)?.toUpperCase() === barcode?.toUpperCase()) return { changed: false };
  if (barcode !== null) {
    if (item.status === 'merged') {
      const s = 'This item was merged into another, so it cannot take a barcode. Put the barcode on the item it was merged into.';
      throw refuse(`setItemBarcode: item ${item.id} is merged`, s, 'barcode');
    }
    if (!ITEM_BARCODE_RE.test(barcode)) {
      const s = 'A barcode is 4 to 64 letters, digits, dots or dashes, with no spaces. Scan it again or type it as printed.';
      throw refuse(`setItemBarcode: bad shape for item ${item.id}`, s, 'barcode');
    }
    const other = await itemsRepo.findItemByBarcode(tx, actor.orgId, barcode);
    if (other && other.id !== item.id) {
      const s = `Barcode ${barcode} is already on ${other.name} (${other.code}).`;
      throw refuse(`setItemBarcode: barcode already on ${other.id}`, s, 'barcode');
    }
  }
  await itemsRepo.updateItem(tx, actor.orgId, input.itemId, { barcode });
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'item.barcode_set',
    storeId: null,
    entityId: input.itemId,
    before: { barcode: item.barcode ?? null },
    after: { barcode },
    source: 'web',
  });
  return { changed: true };
}

/** What the admin review queue reads. Any manager may LOOK; an admin decides (T-502 S2). */
export async function pendingItemRequests(tx: Tx, actor: Actor): Promise<ItemRequestRow[]> {
  const run = async (trx: Tx) => {
    await authorize(trx, actor, 'manage_items', {});
    return itemsRepo.listItemRequests(trx, actor.orgId, { status: 'requested' });
  };
  return run(tx);
}

/** T-696 R3: what a store's answer for one item is - the effective values and the raw override (null = no row). */
interface SellabilityPicture {
  effective: { isPurchasable: boolean; sellableRetail: boolean; sellableWholesale: boolean } | null;
  override: { isPurchasable: boolean | null; sellableRetail: boolean | null; sellableWholesale: boolean | null } | null;
}

async function sellabilityPicture(trx: Tx, orgId: string, storeId: string, itemId: string): Promise<SellabilityPicture> {
  const eff = await itemsRepo.sellabilityAt(trx, orgId, itemId, storeId);
  const row = (await itemsRepo.listStoreSellabilityOverrides(trx, orgId, itemId)).find((o) => o.storeId === storeId);
  return {
    effective: eff ? { isPurchasable: eff.isPurchasable, sellableRetail: eff.sellableRetail, sellableWholesale: eff.sellableWholesale } : null,
    override: row ? { isPurchasable: row.isPurchasable, sellableRetail: row.sellableRetail, sellableWholesale: row.sellableWholesale } : null,
  };
}

/** One `item.sellability_set` row per write, in the writer's own transaction, so the item page's writes are audited too (T-696 R3). */
async function auditSellability(trx: Tx, actor: Actor, storeId: string, itemId: string, before: SellabilityPicture): Promise<void> {
  const after = await sellabilityPicture(trx, actor.orgId, storeId, itemId);
  await auditLogRepo.append(trx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'item.sellability_set',
    storeId,
    entityId: itemId,
    before,
    after,
    source: 'web',
  });
}

/**
 * ⭐ Say what ONE store does with an item, where it differs from the org's answer.
 *
 * ⚠️ Pass `null` for a flag to mean *"no opinion, follow the org"* — not `false`. The difference
 * matters: `false` freezes today's default into a copy that stops tracking it.
 */
export async function setStoreSellability(
  tx: Tx,
  actor: Actor,
  input: {
    storeId: string;
    itemId: string;
    isPurchasable?: boolean | null;
    sellableRetail?: boolean | null;
    sellableWholesale?: boolean | null;
    note?: string | null;
  },
): Promise<void> {
  const run = async (trx: Tx) => {
    await authorize(trx, actor, 'manage_items', {});
    await assertHoldsStore(trx, actor, input.storeId, 'setStoreSellability'); // T-696 R9
    const item = await itemsRepo.getItemById(trx, actor.orgId, input.itemId);
    if (!item) throw gone(`setStoreSellability: item ${input.itemId} does not exist.`, 'item');
    // T-502 A2: a service is only bought and never sold, at any store. The database refuses it too (service_item_never_stocked).
    if (item.kind === 'service') {
      const s = `"${item.name}" is a service (rent, power, water...). It is only bought, so it has no per-store selling setting.`;
      throw refuse(`setStoreSellability: ${item.id} is a service`, s);
    }

    const p = input.isPurchasable ?? null;
    const r = input.sellableRetail ?? null;
    const w = input.sellableWholesale ?? null;
    if (p === null && r === null && w === null) {
      // The DB refuses this too; saying it here explains WHY rather than quoting a constraint.
      throw refuse(
        'setStoreSellability: an override that overrides nothing is noise that looks like a ' +
          'decision. Clear it instead if this store should follow the organisation.',
        'An override that overrides nothing is noise that looks like a decision. Clear it instead if this store should follow the organisation.',
      );
    }
    const before = await sellabilityPicture(trx, actor.orgId, input.storeId, input.itemId);
    await itemsRepo.upsertStoreSellability(trx, {
      orgId: actor.orgId,
      storeId: input.storeId,
      itemId: input.itemId,
      isPurchasable: p,
      sellableRetail: r,
      sellableWholesale: w,
      note: input.note?.trim() || null,
      setBy: actor.personId,
    });
    await auditSellability(trx, actor, input.storeId, input.itemId, before); // T-696 R3
  };
  return run(tx);
}

/** Return a store to the organisation's answer. */
export async function clearStoreSellability(
  tx: Tx,
  actor: Actor,
  input: { storeId: string; itemId: string },
): Promise<{ cleared: boolean }> {
  const run = async (trx: Tx) => {
    await authorize(trx, actor, 'manage_items', {});
    await assertHoldsStore(trx, actor, input.storeId, 'clearStoreSellability'); // T-696 R9
    const before = await sellabilityPicture(trx, actor.orgId, input.storeId, input.itemId);
    const cleared = await itemsRepo.clearStoreSellability(trx, actor.orgId, input.storeId, input.itemId);
    if (cleared) await auditSellability(trx, actor, input.storeId, input.itemId, before); // T-696 R3 (nothing changed when there was no row)
    return { cleared };
  };
  return run(tx);
}

// =====================================================================================
// T-151 - the branch price
// =====================================================================================

export type { BranchPriceRule, BranchPrice } from './branch-price';
export { computeBranchPrice };

/** The figure each pricing mode cannot do without, in the words a screen shows. */
const MODE_FIGURE = {
  fixed: 'The fixed price',
  fixed_markup: 'The markup amount',
  percent_markup: 'The markup percent',
} as const;

/** Say how an item's branch price is worked out. */
export async function setItemPricing(
  tx: Tx,
  actor: Actor,
  input: {
    itemId: string;
    pricingMode: 'fixed' | 'fixed_markup' | 'percent_markup';
    fixedAmount?: string | null;
    markupPercent?: string | null;
    fixedMarkupAmount?: string | null;
    marginAlertThresholdPct?: string | null;
  },
): Promise<void> {
  const run = async (trx: Tx) => {
    await authorize(trx, actor, 'manage_price_lists', {}); // admin-only, like customer price lists (Ian 25 Nov)
    const item = await itemsRepo.getItemById(trx, actor.orgId, input.itemId);
    if (!item) throw gone(`setItemPricing: item ${input.itemId} does not exist.`, 'item');
    if (item.status !== 'active') {
      throw refuse(
        `setItemPricing: ${item.name} is not active (${item.status}).`,
        notActiveItemSentence(item.status, 'given a new price'),
      );
    }

    // ⭐ T-371 (R5, R6) — every figure is parsed AFTER `authorize()`, at its `item_pricing` column's shape. All four
    // columns are NULLABLE with no default, so a blank is stored as null — never a guessed '0'; a blank in the mode's
    // own figure then meets the "needs its own number" refusal below instead of reaching the column as ''.
    const fixedAmount = parseDecimalInput(input.fixedAmount, '14,2', 'setItemPricing: the fixed amount', 'The fixed price', {
      blank: 'null',
    });
    const markupPercent = parseDecimalInput(input.markupPercent, '8,4', 'setItemPricing: the markup percent', 'The markup percent', {
      blank: 'null',
    });
    const fixedMarkupAmount = parseDecimalInput(
      input.fixedMarkupAmount,
      '14,2',
      'setItemPricing: the fixed markup amount',
      'The markup amount',
      { blank: 'null' },
    );
    const marginAlertThresholdPct = parseDecimalInput(
      input.marginAlertThresholdPct,
      '8,4',
      'setItemPricing: the margin alert threshold',
      'The margin alert threshold',
      { blank: 'null' },
    );

    const need = {
      fixed: fixedAmount,
      fixed_markup: fixedMarkupAmount,
      percent_markup: markupPercent,
    }[input.pricingMode];
    if (need == null) {
      throw refuse(
        `setItemPricing: ${input.pricingMode} needs its own number - a mode without one prices ` +
          'at zero, silently.',
        `${MODE_FIGURE[input.pricingMode]} — can't be left blank for this pricing mode. Enter a number.`,
      );
    }
    // T-638: the price a commissary charges stores is a business value with a screen now, so a change is traceable.
    const before = (await itemsRepo.getItemPricing(trx, actor.orgId, input.itemId)) ?? null;
    await itemsRepo.upsertItemPricing(trx, {
      orgId: actor.orgId,
      itemId: input.itemId,
      pricingMode: input.pricingMode,
      fixedAmount,
      markupPercent,
      fixedMarkupAmount,
      marginAlertThresholdPct,
      setBy: actor.personId,
    });
    await auditLogRepo.append(trx, actor.orgId, {
      actorPersonId: actor.personId,
      action: 'item_pricing.set',
      storeId: null,
      entityId: input.itemId,
      before: before && { pricingMode: before.pricingMode, fixedAmount: before.fixedAmount, markupPercent: before.markupPercent, fixedMarkupAmount: before.fixedMarkupAmount, marginAlertThresholdPct: before.marginAlertThresholdPct },
      after: { pricingMode: input.pricingMode, fixedAmount, markupPercent, fixedMarkupAmount, marginAlertThresholdPct },
      source: 'web',
    });
  };
  return run(tx);
}

/**
 * Price this item off ANOTHER item's cost - v1's `costBasisProductId`. Sliced meat prices off its
 * source slab, which is the thing actually bought and so the only one with a real received cost.
 */
export async function setCostBasisItem(
  tx: Tx,
  actor: Actor,
  input: { itemId: string; costBasisItemId: string | null },
): Promise<void> {
  const run = async (trx: Tx) => {
    await authorize(trx, actor, 'manage_items', {});
    const item = await itemsRepo.getItemById(trx, actor.orgId, input.itemId);
    if (!item) throw gone(`setCostBasisItem: item ${input.itemId} does not exist.`, 'item');

    if (input.costBasisItemId) {
      if (input.costBasisItemId === input.itemId) {
        throw refuse('setCostBasisItem: an item cannot price off itself.', 'An item cannot price off itself.');
      }
      const basis = await itemsRepo.getItemById(trx, actor.orgId, input.costBasisItemId);
      if (!basis) throw gone('setCostBasisItem: the cost-basis item does not exist.', 'cost-basis item');
      // A chain that loops would resolve forever, or resolve to whichever link happened to be
      // read first. Refused outright rather than depth-limited.
      const seen = new Set<string>([input.itemId]);
      let cursor: string | null = input.costBasisItemId;
      while (cursor) {
        if (seen.has(cursor)) {
          throw refuse(
            'setCostBasisItem: that link would form a cycle, and a cycle prices off itself ' +
              'eventually. Point it at something that has its own purchase history.',
            'That link would form a cycle, and a cycle prices off itself eventually. Point it at something that has its own purchase history.',
          );
        }
        seen.add(cursor);
        const next = await itemsRepo.getItemById(trx, actor.orgId, cursor);
        cursor = next?.costBasisItemId ?? null;
      }
    }
    await itemsRepo.updateItem(trx, actor.orgId, input.itemId, {
      costBasisItemId: input.costBasisItemId,
    });
  };
  return run(tx);
}

/**
 * What this item should be charged to a branch at, right now.
 *
 * Undefined when nothing can cost it - the caller surfaces that as "cost not set" rather than
 * silently pricing at zero, exactly as v1 does.
 */
export async function branchPriceFor(
  tx: Tx,
  orgId: string,
  itemId: string,
): Promise<(BranchPrice & { basisFrom: 'own' | 'linked' | 'produced'; basisProducedOn?: string; basisStoreName?: string }) | undefined> {
  const rule = await itemsRepo.getItemPricing(tx, orgId, itemId);
  if (!rule) return undefined;
  const basis = await itemsRepo.costBasisFor(tx, orgId, itemId);
  // A fixed price needs no basis at all - it is a number somebody chose.
  if (!basis && rule.pricingMode !== 'fixed') return undefined;
  const computed = computeBranchPrice(rule, basis?.basis ?? '0');
  return { ...computed, basisFrom: basis?.basisFrom ?? 'own', basisProducedOn: basis?.producedOn, basisStoreName: basis?.storeName };
}
