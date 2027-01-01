/**
 * T-389 S4 (DEF-617): the item-page forms that keep what was typed after a refused save. Not a `'use server'` file,
 * so the page and the actions import one definition. Only user-editable controls: never the hidden itemId or storeId.
 * The record is the item id, except store sellability, whose record is the store id (the page is already one item).
 *
 * T-689 S1: the item record is ONE form now (`ITEM_EDIT`), replacing the six per-block forms. The chip list's mirrored inputs
 * (`aliasKeep`, `aliasAdd`) are hidden, so the browser never lists them as "changed"; `saveItemAction` adds them to the kept names.
 */
import { defineTypedForm } from '@/lib/keep-typing';

export const ITEM_EDIT = defineTypedForm({
  form: 'item.edit',
  fields: [
    'isPurchasable', 'sellableRetail', 'sellableWholesale',
    'name', 'code', 'adoptSuggestedCode', 'aliasKeep', 'aliasAdd', 'aliasDraft',
    'barcode', 'expenseCategoryId', 'expenseSubcategoryId', 'parentId', 'packUnit', 'packSize', 'baseUnit',
  ],
});

/** The control a refusal names, as the flash `field` (an element id, kebab-case, T-387 S4). Shared by the action and the page. */
export const ITEM_EDIT_FIELD_IDS = {
  flags: 'item-flags',
  name: 'item-name',
  code: 'item-code',
  aliases: 'item-alias-draft',
  barcode: 'item-barcode',
  category: 'item-category',
  subcategory: 'item-subcategory',
  variant: 'item-variant',
  pack: 'item-pack',
  unit: 'item-unit',
} as const;

export const ITEM_STORE_SELLABILITY = defineTypedForm({
  form: 'item.storeSellability',
  fields: ['isPurchasable', 'sellableRetail', 'sellableWholesale', 'note'],
});
export const ITEM_PRICING = defineTypedForm({ form: 'item.pricing', fields: ['pricingMode', 'fixedAmount', 'fixedMarkupAmount', 'markupPercent', 'marginAlertThresholdPct'] }); // T-638

/** T-767 S3: the "Decide" window of an item request waiting for an admin. The record is the REQUEST id (also kept as `requestId`, so a refusal always has something to reopen with). One key for both forms in the window; no name is shared. */
export const ITEM_REQUEST_DECISION = defineTypedForm({
  form: 'item.requestDecision',
  fields: ['requestId', 'baseUnit', 'expenseCategoryId', 'expenseSubcategoryId', 'variantOfItemId', 'code', 'isPurchasable', 'sellableRetail', 'sellableWholesale', 'note'],
});
