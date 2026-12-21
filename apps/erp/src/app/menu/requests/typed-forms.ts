/**
 * T-401 S4: the one typed form on /menu/requests. A request that is held back for a look-alike (or refused) keeps what the
 * manager typed, so "Send request anyway" and a corrected resubmit need no retyping. The key is shared by the action
 * (`keepTyping`) and the page (`typedFor`), so it cannot drift. Docs: lib/keep-typing.ts, docs/tasks/389-refused-save-keeps-typing.md.
 */
import { defineTypedForm } from '@/lib/keep-typing';

export const ITEM_REQUEST = defineTypedForm({
  form: 'menu.itemRequest',
  fields: ['storeId', 'name', 'itemType', 'categoryId', 'note'],
  singleton: true,
});

/**
 * T-767 S3: the "Decide" window of a menu request waiting for the head office. The record is the REQUEST id (also kept as `id`, so a refusal always has something to
 * reopen with). One key for the three forms in the window (approve, mark duplicate, reject); no name is shared between them except that id.
 */
export const ITEM_REQUEST_DECISION = defineTypedForm({
  form: 'menu.itemRequestDecision',
  fields: ['id', 'categoryId', 'itemId', 'note'],
});
