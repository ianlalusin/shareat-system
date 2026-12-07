/**
 * T-389 (DEF-617): the store-detail forms that keep what was typed after a refused save. Not a `'use server'` file,
 * so the page and the actions import one definition. Only user-editable controls: never the hidden storeId or
 * confirmedPlan. The record is the store id for all three.
 */
import { defineTypedForm } from '@/lib/keep-typing';

/** T-689 S2: the one "Edit store" form (details + how it keeps stock). The record is the store id. */
export const STORE_EDIT = defineTypedForm({
  form: 'store.edit',
  fields: ['name', 'timezone', 'address', 'contactNumber', 'tinBranchCode', 'stockModel'],
});

/** Plain-error branches only; the confirm-to-proceed branch keeps its own keep keys. */
export const STORE_OPENING_DATE = defineTypedForm({
  form: 'store.openingDate',
  fields: ['openingDate'],
});

/** T-533 S1: the Set POS mode form (record = store id). Kept after a refused switch so the reason is not retyped. */
export const STORE_POS_MODE = defineTypedForm({
  form: 'store.posMode',
  fields: ['mode', 'liveFrom', 'reason'],
});

/** T-508 S2b: a kitchen station's edit form (record = station id). T-672 S5: the routing picker family is gone (each row saves at once, the bulk bar says its answer in words). */
export const KITCHEN_STATION_EDIT = defineTypedForm({
  form: 'kitchen.station',
  fields: ['name', 'slaMinutes', 'printOnOutage', 'sortOrder'],
});

/** T-689 S2: the id of the control a refusal marks and focuses, per field `saveStore` can name. Must match `^[a-z0-9-]{1,40}$`. */
export const STORE_EDIT_FIELD_IDS = {
  name: 'store-name',
  timezone: 'store-timezone',
  address: 'store-address',
  contactNumber: 'store-contact',
  tinBranchCode: 'store-tin',
  stockModel: 'store-stock-model',
} as const;
