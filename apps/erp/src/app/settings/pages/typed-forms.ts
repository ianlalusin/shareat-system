/**
 * T-389: the Staff pages Edit window keeps what was ticked after a refused save. Not a `'use server'` file, so the page and the action import one definition.
 * The record is the page's switch key (`leave`).
 */
import { defineTypedForm } from '@/lib/keep-typing';

export const STAFF_PAGE_EDIT = defineTypedForm({
  form: 'settings.staffPage',
  fields: ['managers', 'staff'],
});
