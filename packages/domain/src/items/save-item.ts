/**
 * T-689 S1 - the item record's ONE save. Thin on purpose: it owns no rule. It loads the item, works out what the PERSON changed, and
 * calls the EXISTING rule owner only for a field that changed, in the order below, all inside the caller's transaction (domain
 * functions take a `tx`, never open one - T-398 S2), so a refusal anywhere rolls the whole save back.
 *
 * Why "only for a changed field": `renameItem`, `setItemVariantOf`, `changeItemBaseUnit` and `setItemExpenseCategory` call
 * `authorize` BEFORE their own no-op check, so calling them with an unchanged value would refuse a manager who changed only a tick.
 * A field posted unchanged is therefore ignored for any role; a field posted CHANGED goes to its owner, whose gate refuses a person
 * without the right (the whole save, never a silent drop).
 *
 * STALE FORM (M1): the form also posts the values it was OPENED with (`opened`). What the person changed is posted-vs-opened, never
 * posted-vs-current: a field they did not change is not written (so someone else's edit, or a name added after the page loaded, is
 * kept), and a field they DID change that someone else also changed since is refused whole (`staleRefusal`), before anything is
 * written. With no `opened`, the opened value is the current one (the person saw what is stored).
 *
 * The order is not arbitrary (found from the rule owners):
 *   1 flags            - so "untick Bought, clear the category" works (a purchasable item cannot clear its category);
 *   1b barcode         - manage_items, like the flags; independent of everything below;
 *   2 remove names     - before the rename, because a name an other-name still holds is refused ("chili" removed, item renamed "chili");
 *   3 rename           - name and code;
 *   4 add names        - after the rename, so the old name can be kept as an other name;
 *   5 category, 6 variation, 7 pack, 8 unit (the pack first, so "no pack" and a new unit save together).
 * Each step is tagged with its control: the RULE OWNER names the field on its refusal (`field`, L5); the step is only the fallback.
 * Audit rows are the rule owners' own, written in the same transaction, so a refused save writes none.
 */
import { can, type Actor } from '@shareat/auth';
import { itemsRepo, type Tx } from '@shareat/db';
import type { BaseUnit, PurchaseUnit } from '@shareat/db/schema';
import { ITEMS_PACK_RULES, ITEMS_RENAME_RULES, ITEMS_UNIT_RULES } from '../field-rules/items';
import { assertFieldRules } from '../shared/field-rules-assert';
import { fieldOfError, refuseAtField } from '../shared/field-refusal';
import { gone, refuse } from '../shared/refusal';
import { plainNumber } from '../shared/pack';
import { judge, staleRefusal, type Verdict } from '../shared/stale-edit';
import { addItemAlias, changeItemBaseUnit, normaliseItemBarcode, normaliseItemName, removeItemAlias, renameItem, setItemBarcode, setItemExpenseCategory, setItemPurchaseUnit, setItemVariantOf, updateItem } from './index';

type Flags = { isPurchasable: boolean; sellableRetail: boolean; sellableWholesale: boolean };

/** What the "Pack" boxes hold: a kind of pack (null = "No pack") and how many base units are in one. */
export type PackInput = { unit: string | null; size: string | null };

/** A field left out (`undefined`) was not on the form: it is not looked at. */
export interface SaveItemInput {
  itemId: string;
  flags?: Flags;
  name?: string;
  code?: string;
  adoptSuggestedCode?: boolean;
  /** The ids of the other names that stay. Present only when the list was on the form. */
  aliasKeepIds?: readonly string[];
  /** New other names, in the order typed. */
  aliasAdd?: readonly string[];
  expenseCategoryId?: string | null;
  expenseSubcategoryId?: string | null;
  /** T-728: the maker's barcode; blank or `null` clears it. */
  barcode?: string | null;
  /** `null` = a top-level item. */
  parentId?: string | null;
  baseUnit?: BaseUnit;
  pack?: PackInput;
  /** What the form showed when it was opened. A part left out means "the current value". */
  opened?: {
    flags?: Flags;
    name?: string;
    code?: string;
    /** Ids of the other names the person saw: only these can be removed by this save. */
    aliasIds?: readonly string[];
    expenseCategoryId?: string | null;
    expenseSubcategoryId?: string | null;
    barcode?: string | null;
    parentId?: string | null;
    baseUnit?: BaseUnit;
    pack?: PackInput;
  };
}

/** The control keys a refusal can name, in the order the steps run. */
export type SaveItemField = 'flags' | 'name' | 'code' | 'aliases' | 'barcode' | 'category' | 'subcategory' | 'variant' | 'pack' | 'unit';

const FLAG_LABELS = { isPurchasable: 'Bought from suppliers', sellableRetail: 'Sold à la carte', sellableWholesale: 'Sold wholesale' } as const;

/** A rule owner names its control by rule name; the screen calls the unit box `unit`. */
function fieldFor(err: unknown, fallback: SaveItemField): SaveItemField {
  const f = fieldOfError(err, fallback);
  return f === 'baseUnit' ? 'unit' : (f as SaveItemField);
}

export async function saveItem(tx: Tx, actor: Actor, input: SaveItemInput): Promise<{ changed: string[] }> {
  // The field checks (T-440 S9 (iii)) run FIRST and only for a caller the rule owner's own gate would let in, so a person without the
  // right is told "you may not", never "your name is wrong", and a blank name or unit is refused before any lookup.
  if (input.name !== undefined && (await can(tx, actor, 'approve_item', {}))) {
    try {
      assertFieldRules(ITEMS_RENAME_RULES, { name: input.name, code: input.code ?? '' });
    } catch (err) {
      throw refuseAtField(fieldFor(err, 'name'), err);
    }
  }
  if (input.baseUnit !== undefined && (await can(tx, actor, 'approve_item', {}))) {
    try {
      assertFieldRules(ITEMS_UNIT_RULES, { baseUnit: input.baseUnit });
    } catch (err) {
      throw refuseAtField('unit', err);
    }
  }
  if (input.pack !== undefined && (await can(tx, actor, 'approve_item', {}))) {
    try {
      assertFieldRules(ITEMS_PACK_RULES, { packSize: input.pack.size });
    } catch (err) {
      throw refuseAtField('pack', err);
    }
  }
  const item = await itemsRepo.getItemById(tx, actor.orgId, input.itemId);
  if (!item) throw gone(`saveItem: item ${input.itemId} does not exist.`, 'item');
  const o = input.opened ?? {};
  const changed: string[] = [];
  const stale = (field: SaveItemField) => staleRefusal(field, 'item');
  const sameCode = (a: string, b: string) => a.trim().toUpperCase() === b.trim().toUpperCase();

  // --- Decide, before anything is written, what the person changed and whether someone else got there first. ---
  const flagDiff: Partial<Record<keyof typeof FLAG_LABELS, boolean>> = {};
  if (input.flags) {
    for (const key of Object.keys(FLAG_LABELS) as (keyof typeof FLAG_LABELS)[]) {
      const v = judge(o.flags?.[key] ?? item[key], input.flags[key], item[key]);
      if (v === 'stale') throw stale('flags');
      if (v === 'apply') flagDiff[key] = input.flags[key];
    }
  }

  const nameV: Verdict = input.name === undefined ? 'skip' : judge(o.name !== undefined ? normaliseItemName(o.name) : item.name, normaliseItemName(input.name), item.name);
  if (nameV === 'stale') throw stale('name');
  const codeV: Verdict = input.code === undefined || input.name === undefined ? 'skip' : judge(o.code ?? item.code, input.code, item.code, sameCode);
  if (codeV === 'stale') throw stale('code');
  // The "use the suggested code" tick is a change only together with a changed name (the suggestion is made from the new name).
  const adopt = input.adoptSuggestedCode === true && nameV === 'apply';
  const wantsRename = nameV === 'apply' || codeV === 'apply' || adopt;

  let categoryV: Verdict = 'skip';
  if (input.expenseCategoryId !== undefined) {
    const pair = (c: string | null, s: string | null) => `${c ?? ''}|${s ?? ''}`;
    categoryV = judge(
      pair(o.expenseCategoryId !== undefined ? o.expenseCategoryId : (item.expenseCategoryId ?? null), o.expenseSubcategoryId !== undefined ? o.expenseSubcategoryId : (item.expenseSubcategoryId ?? null)),
      pair(input.expenseCategoryId, input.expenseSubcategoryId ?? null),
      pair(item.expenseCategoryId ?? null, item.expenseSubcategoryId ?? null),
    );
    if (categoryV === 'stale') throw stale('category');
  }
  // T-728: the barcode, compared ignoring case and surrounding spaces; blank and "none" are the same thing.
  const barcodeText = (v: string | null | undefined) => normaliseItemBarcode(v) ?? '';
  const sameBarcode = (a: string, b: string) => a.toUpperCase() === b.toUpperCase();
  const barcodeV: Verdict =
    input.barcode === undefined ? 'skip' : judge(o.barcode !== undefined ? barcodeText(o.barcode) : barcodeText(item.barcode), barcodeText(input.barcode), barcodeText(item.barcode), sameBarcode);
  if (barcodeV === 'stale') throw stale('barcode');
  const variantV: Verdict = input.parentId === undefined ? 'skip' : judge(o.parentId !== undefined ? o.parentId : (item.variantOfItemId ?? null), input.parentId, item.variantOfItemId ?? null);
  if (variantV === 'stale') throw stale('variant');
  const unitV: Verdict = input.baseUnit === undefined ? 'skip' : judge(o.baseUnit ?? item.baseUnit, input.baseUnit, item.baseUnit);
  if (unitV === 'stale') throw stale('unit');
  const packText = (p: PackInput) => (p.unit ? `${p.unit}|${plainNumber((p.size ?? '').trim())}` : '');
  const storedPack: PackInput = { unit: item.purchaseUnit, size: item.purchaseFactor };
  const openedPack = o.pack ?? storedPack;
  const packV: Verdict = input.pack === undefined ? 'skip' : judge(packText(openedPack), packText(input.pack), packText(storedPack));
  if (packV === 'stale') throw stale('pack');
  // "No pack" keeps the old size in its box; a NEW size with no kind of pack would be dropped silently, so it is refused.
  if (input.pack && !input.pack.unit) {
    const size = plainNumber((input.pack.size ?? '').trim());
    if (size !== '' && size !== plainNumber(openedPack.size ?? '')) {
      throw refuseAtField('pack', refuse('saveItem: a pack size with no kind of pack', 'Choose what the pack is (box, pack, case...), or clear its size.'));
    }
  }

  // Other names: only a name the person SAW and took off the list is removed. A name added since the page loaded was never theirs to remove.
  const stored = input.aliasKeepIds || input.aliasAdd ? await itemsRepo.listAliasesForItem(tx, actor.orgId, input.itemId) : [];
  const removeIds: string[] = [];
  if (input.aliasKeepIds) {
    const keep = new Set(input.aliasKeepIds);
    const seen = o.aliasIds ? new Set(o.aliasIds) : null;
    for (const a of stored) if (!keep.has(a.id) && (seen === null || seen.has(a.id))) removeIds.push(a.id);
  }
  // A name already on this item (someone else added the same one) needs no second add.
  const have = new Set(stored.filter((a) => !removeIds.includes(a.id)).map((a) => a.alias.trim().toLowerCase()));
  const addNames = (input.aliasAdd ?? []).filter((a) => !have.has(normaliseItemName(a).toLowerCase()));

  // 1. Flags (manage_items, enforced by updateItem).
  if (Object.keys(flagDiff).length > 0) {
    for (const key of Object.keys(flagDiff) as (keyof typeof FLAG_LABELS)[]) changed.push(FLAG_LABELS[key]);
    try {
      await updateItem(tx, actor, input.itemId, flagDiff);
    } catch (err) {
      throw refuseAtField(fieldFor(err, 'flags'), err);
    }
  }

  // 1b. Barcode (manage_items, enforced by setItemBarcode).
  if (barcodeV === 'apply') {
    try {
      await setItemBarcode(tx, actor, { itemId: input.itemId, barcode: normaliseItemBarcode(input.barcode) });
    } catch (err) {
      throw refuseAtField(fieldFor(err, 'barcode'), err);
    }
    changed.push('Barcode');
  }

  // 2. Removed other names (approve_item_request, enforced by removeItemAlias).
  let aliasesChanged = false;
  for (const aliasId of removeIds) {
    try {
      await removeItemAlias(tx, actor, { aliasId });
    } catch (err) {
      throw refuseAtField(fieldFor(err, 'aliases'), err);
    }
    aliasesChanged = true;
  }

  // 3. Name and code (approve_item, enforced by renameItem). Only what the person changed goes in; the rest rides as it is stored now.
  if (wantsRename) {
    const name = nameV === 'apply' ? (input.name as string) : item.name;
    const code = codeV === 'apply' ? (input.code as string) : item.code;
    try {
      const r = await renameItem(tx, actor, { itemId: input.itemId, name, code, ...(adopt ? { adoptSuggestedCode: true } : {}) });
      if (r.changed) {
        if (normaliseItemName(name) !== item.name) changed.push('Name');
        if (adopt || !sameCode(code, item.code)) changed.push('Code');
      }
    } catch (err) {
      throw refuseAtField(fieldFor(err, 'name'), err);
    }
  }

  // 4. Added other names (approve_item_request, enforced by addItemAlias).
  for (const alias of addNames) {
    try {
      await addItemAlias(tx, actor, { itemId: input.itemId, alias });
    } catch (err) {
      throw refuseAtField(fieldFor(err, 'aliases'), err);
    }
    aliasesChanged = true;
  }
  if (aliasesChanged) changed.push('Other names');

  // 5. Expense category and sub-category (approve_item_request, enforced by setItemExpenseCategory).
  if (categoryV === 'apply') {
    try {
      await setItemExpenseCategory(tx, actor, { itemId: input.itemId, expenseCategoryId: input.expenseCategoryId ?? null, expenseSubcategoryId: input.expenseSubcategoryId ?? null });
    } catch (err) {
      throw refuseAtField(fieldFor(err, 'category'), err);
    }
    changed.push('Expense category');
  }

  // 6. Variation of (approve_item, enforced by setItemVariantOf).
  if (variantV === 'apply') {
    try {
      await setItemVariantOf(tx, actor, { itemId: input.itemId, parentId: input.parentId ?? null });
    } catch (err) {
      throw refuseAtField(fieldFor(err, 'variant'), err);
    }
    changed.push('Variation of');
  }

  // 7. Pack (approve_item, enforced by setItemPurchaseUnit).
  if (packV === 'apply') {
    const { unit, size } = input.pack!;
    try {
      if (unit && !(size ?? '').trim()) throw refuse('saveItem: a pack with no size', 'Give the size of one pack.');
      await setItemPurchaseUnit(tx, actor, { itemId: input.itemId, purchaseUnit: (unit || null) as PurchaseUnit | null, purchaseFactor: unit ? size!.trim() : null });
    } catch (err) {
      throw refuseAtField(fieldFor(err, 'pack'), err);
    }
    changed.push('Pack');
  }

  // 8. Measured in (approve_item; the database trigger decides "has history").
  if (unitV === 'apply') {
    try {
      await changeItemBaseUnit(tx, actor, { itemId: input.itemId, baseUnit: input.baseUnit as BaseUnit });
    } catch (err) {
      throw refuseAtField(fieldFor(err, 'unit'), err);
    }
    changed.push('Measured in');
  }

  return { changed };
}
