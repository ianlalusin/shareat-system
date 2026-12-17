/**
 * T-741 S3 / T-389: the reason-list Edit keeps what was typed after a refused save. Not a 'use server' file, so the page and the actions import one definition.
 * The record is the reason id; never a hidden id.
 */
import { defineTypedForm } from '@/lib/keep-typing';

export const REASON_EDIT = defineTypedForm({
  form: 'reasonOption.edit',
  fields: ['label', 'sortOrder', 'active'],
});
