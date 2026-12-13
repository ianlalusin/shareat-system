/**
 * T-713: the customer profile's price-list picker keeps what was chosen after a refused save. Not a `'use server'` file,
 * so the page and the action import one definition. The record is the customer id.
 */
import { defineTypedForm } from '@/lib/keep-typing';

export const CUSTOMER_PRICE_LIST = defineTypedForm({
  form: 'customer.priceList',
  fields: ['priceListId'],
});
