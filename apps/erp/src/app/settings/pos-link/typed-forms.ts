/**
 * T-389 (DEF-617): the POS-link forms that keep what was typed after a refused save. Not a `'use server'` file, so the
 * page and the actions import the same definitions and the form keys cannot drift. Only user-editable controls are
 * listed: never a hidden id (storeId, tenderId, version, storeName).
 */
import { defineTypedForm } from '@/lib/keep-typing';

/** One tender's edit form. The record is the tender id. */
export const TENDER_EDIT = defineTypedForm({
  form: 'tender.edit',
  fields: ['moneyAccountId', 'posV1Alias'],
});

/** T-629: one master payment option's edit form. The record is the option id. */
export const PAYMENT_OPTION_EDIT = defineTypedForm({
  form: 'paymentOption.edit',
  fields: ['name', 'kind'],
});

/** A linked store's link record. The record is the store id. `posStoreName` exists only while the POS bridge is down. */
export const POS_LINK_EDIT = defineTypedForm({
  form: 'posLink.edit',
  fields: ['posStoreId', 'posStoreName', 'salesChannelId', 'posTaxType', 'v1LastDay'],
});

/** T-707: a linked store's v1 ERP settings. The record is the store id. Only the id is kept: the channel selects follow the live v1 list. */
export const V1_ERP_EDIT = defineTypedForm({
  form: 'v1ErpLink.edit',
  fields: ['v1ErpStoreId'],
});
