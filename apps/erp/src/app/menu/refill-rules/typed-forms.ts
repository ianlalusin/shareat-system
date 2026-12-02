/**
 * T-389 (DEF-617) for `/menu/refill-rules`: the form that keeps what was typed after a refused save. Not a `'use server'` file, so the page and the action
 * import the same definition. Only user-editable controls are listed, never the hidden storeId. The record is the store id.
 */
import { defineTypedForm } from '@/lib/keep-typing';

export const REFILL_RULES_EDIT = defineTypedForm({
  form: 'refillRules.edit',
  fields: ['cooldownSeconds', 'kitchenMinutes', 'firstServingMinutes'],
});
