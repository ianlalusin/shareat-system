/**
 * T-689 S1 - the item record's ONE save. Thin on purpose: it owns no rule. It loads the item, compares each submitted field with
 * what is stored, and calls the EXISTING rule owner only for a field that changed, in the order below, all inside the caller's
 * transaction (domain functions take a `tx`, never open one - T-398 S2), so a refusal anywhere rolls the whole save back.
 *
 * Why "only for a changed field": `renameItem`, `setItemVariantOf`, `changeItemBaseUnit` and `setItemExpenseCategory` call
 * `authorize` BEFORE their own no-op check, so calling them with an unchanged value would refuse a manager who changed only a tick.
 * A field posted unchanged is therefore ignored for any role; a field posted CHANGED goes to its owner, whose gate refuses a person
 * without the right (the whole save, never a silent drop).
 *
 * The order is not arbitrary (found from the rule owners):
 *   1 flags            - so "untick Bought, clear the category" works (a purchasable item cannot clear its category);
 *   2 remove names     - before the rename, because a name an other-name still holds is refused ("chili" removed, item renamed "chili");
 *   3 rename           - name and code;
 *   4 add names        - after the rename, so the old name can be kept as an other name;
 *   5 category, 6 variation, 7 unit.
 * Each step is tagged with its control (`refuseAtField`) so the screen marks it. Audit rows are the rule owners' own, written in the
 * same transaction, so a refused save writes none.
 */
import { can, type Actor } from '@shareat/auth';
import { itemsRepo, type Tx } from '@shareat/db';
import type { BaseUnit } from '@shareat/db/schema';
import { ITEMS_RENAME_RULES, ITEMS_UNIT_RULES } from '../field-rules/items';
import { assertFieldRules } from '../shared/field-rules-assert';
import { refuseAtField } from '../shared/field-refusal';
import { gone } from '../shared/refusal';
import { addItemAlias, changeItemBaseUnit, normaliseItemName, removeItemAlias, renameItem, setItemExpenseCategory, setItemVariantOf, updateItem } from './index';

/** A field left out (`undefined`) was not on the form: it is not looked at. */
export interface SaveItemInput {
  itemId: string;
  flags?: { isPurchasable: boolean; sellableRetail: boolean; sellableWholesale: boolean };
  name?: string;
  code?: string;
  adoptSuggestedCode?: boolean;
  /** The ids of the other names that stay. Every stored name not listed is removed. Present only when the list was on the form. */
  aliasKeepIds?: readonly string[];
  /** New other names, in the order typed. */
  aliasAdd?: readonly string[];
  expenseCategoryId?: string | null;
  expenseSubcategoryId?: string | null;
  /** `null` = a top-level item. */
  parentId?: string | null;
  baseUnit?: BaseUnit;
}

/** The control keys a refusal can name, in the order the steps run. */
export type SaveItemField = 'flags' | 'name' | 'code' | 'aliases' | 'category' | 'subcategory' | 'variant' | 'unit';

const FLAG_LABELS = { isPurchasable: 'Bought from suppliers', sellableRetail: 'Sold à la carte', sellableWholesale: 'Sold wholesale' } as const;

/** Which control a category refusal belongs to: the sub-category sentences all talk about the sub-category. */
function categoryFieldOf(err: unknown): SaveItemField {
  const raw = err instanceof Error ? `${err.message} ${(err as { userMessage?: string }).userMessage ?? ''}` : '';
  return /sub-?category/i.test(raw) ? 'subcategory' : 'category';
}

/** A refusal from the rename belongs to the Code box when its own text is about the code (a taken or badly shaped code), else to the Name box. */
function renameFieldOf(err: unknown): SaveItemField {
  const raw = err instanceof Error ? `${err.message} ${(err as { userMessage?: string }).userMessage ?? ''}`.toLowerCase() : '';
  return raw.includes('code') && !raw.includes('name') ? 'code' : 'name';
}

export async function saveItem(tx: Tx, actor: Actor, input: SaveItemInput): Promise<{ changed: string[] }> {
  // The field checks (T-440 S9 (iii)) run FIRST and only for a caller the rule owner's own gate would let in, so a person without the
  // right is told "you may not", never "your name is wrong", and a blank name or unit is refused before any lookup.
  if (input.name !== undefined && (await can(tx, actor, 'approve_item', {}))) {
    try {
      assertFieldRules(ITEMS_RENAME_RULES, { name: input.name, code: input.code ?? '' });
    } catch (err) {
      throw refuseAtField(err instanceof Error && err.message.includes('.code:') ? 'code' : 'name', err);
    }
  }
  if (input.baseUnit !== undefined && (await can(tx, actor, 'approve_item', {}))) {
    try {
      assertFieldRules(ITEMS_UNIT_RULES, { baseUnit: input.baseUnit });
    } catch (err) {
      throw refuseAtField('unit', err);
    }
  }
  const item = await itemsRepo.getItemById(tx, actor.orgId, input.itemId);
  if (!item) throw gone(`saveItem: item ${input.itemId} does not exist.`, 'item');
  const changed: string[] = [];

  // 1. Flags (manage_items, enforced by updateItem).
  if (input.flags) {
    const diff: Partial<Record<keyof typeof FLAG_LABELS, boolean>> = {};
    for (const key of Object.keys(FLAG_LABELS) as (keyof typeof FLAG_LABELS)[]) {
      if (input.flags[key] !== item[key]) {
        diff[key] = input.flags[key];
        changed.push(FLAG_LABELS[key]);
      }
    }
    if (Object.keys(diff).length > 0) {
      try {
        await updateItem(tx, actor, input.itemId, diff);
      } catch (err) {
        throw refuseAtField('flags', err);
      }
    }
  }

  // 2. Removed other names (approve_item_request, enforced by removeItemAlias).
  let aliasesChanged = false;
  if (input.aliasKeepIds) {
    const keep = new Set(input.aliasKeepIds);
    const stored = await itemsRepo.listAliasesForItem(tx, actor.orgId, input.itemId);
    for (const a of stored) {
      if (keep.has(a.id)) continue;
      try {
        await removeItemAlias(tx, actor, { aliasId: a.id });
      } catch (err) {
        throw refuseAtField('aliases', err);
      }
      aliasesChanged = true;
    }
  }

  // 3. Name and code (approve_item, enforced by renameItem). Only a changed name or code, or the "use the suggested code" tick, goes in.
  const typedCode = input.code?.trim();
  const wantsRename =
    input.name !== undefined &&
    (normaliseItemName(input.name) !== item.name ||
      (typedCode !== undefined && typedCode.toUpperCase() !== item.code.toUpperCase()) ||
      input.adoptSuggestedCode === true);
  if (wantsRename) {
    const name = input.name ?? item.name;
    const code = input.code ?? item.code;
    try {
      const r = await renameItem(tx, actor, { itemId: input.itemId, name, code, ...(input.adoptSuggestedCode === true ? { adoptSuggestedCode: true } : {}) });
      if (r.changed) {
        if (normaliseItemName(name) !== item.name) changed.push('Name');
        if (input.adoptSuggestedCode === true || code.trim().toUpperCase() !== item.code.toUpperCase()) changed.push('Code');
      }
    } catch (err) {
      throw refuseAtField(renameFieldOf(err), err);
    }
  }

  // 4. Added other names (approve_item_request, enforced by addItemAlias).
  for (const alias of input.aliasAdd ?? []) {
    try {
      await addItemAlias(tx, actor, { itemId: input.itemId, alias });
    } catch (err) {
      throw refuseAtField('aliases', err);
    }
    aliasesChanged = true;
  }
  if (aliasesChanged) changed.push('Other names');

  // 5. Expense category and sub-category (approve_item_request, enforced by setItemExpenseCategory).
  if (input.expenseCategoryId !== undefined) {
    const categoryId = input.expenseCategoryId;
    const subId = input.expenseSubcategoryId ?? null;
    if ((item.expenseCategoryId ?? null) !== categoryId || (item.expenseSubcategoryId ?? null) !== subId) {
      try {
        await setItemExpenseCategory(tx, actor, { itemId: input.itemId, expenseCategoryId: categoryId, expenseSubcategoryId: subId });
      } catch (err) {
        throw refuseAtField(categoryFieldOf(err), err);
      }
      changed.push('Expense category');
    }
  }

  // 6. Variation of (approve_item, enforced by setItemVariantOf).
  if (input.parentId !== undefined && (item.variantOfItemId ?? null) !== input.parentId) {
    try {
      await setItemVariantOf(tx, actor, { itemId: input.itemId, parentId: input.parentId });
    } catch (err) {
      throw refuseAtField('variant', err);
    }
    changed.push('Variation of');
  }

  // 7. Measured in (approve_item; the database trigger decides "has history").
  if (input.baseUnit !== undefined && input.baseUnit !== item.baseUnit) {
    try {
      await changeItemBaseUnit(tx, actor, { itemId: input.itemId, baseUnit: input.baseUnit });
    } catch (err) {
      throw refuseAtField('unit', err);
    }
    changed.push('Measured in');
  }

  return { changed };
}
