/**
 * T-713: the customer profile's price-list picker keeps what was chosen after a refused save. Not a `'use server'` file,
 * so the page and the action import one definition. The record is the customer id.
 */
import { defineTypedForm } from '@/lib/keep-typing';

export const CUSTOMER_PRICE_LIST = defineTypedForm({
  form: 'customer.priceList',
  fields: ['priceListId'],
});

/** T-701 S3 (it was T-718's rename): the setup's one Edit - name and rule. The record is the price list id. */
export const PRICE_SETUP_EDIT = defineTypedForm({
  form: 'priceSetup.edit',
  fields: ['name', 'defaultMode', 'defaultRate'],
});
