/**
 * T-727 - the ONE place that decides whether the diner app is on at a store. docs/tasks/727-diner-erp-controls.md rule 1.
 *
 * It works at a store only when ALL THREE hold: the org's master switch (business rule `customer.app_enabled`), the STORE's own switch (`pos_stores.diner_app_enabled`, set on
 * Settings > Customer app) and the POS runs there (`pos_stores.mode` is test or live). Issuing a code, joining, and every later diner call read this one helper, not copies.
 * A refusal is DINER_OFF: "Ordering from your phone isn't on at this store."
 */
import type { Tx } from '@shareat/db';
import { toBusinessDate } from '@shareat/core/datetime';
import { loadRuleBook } from '../business-rules/rules';

const POS_RUNS = new Set(['test', 'live']);

/** The org-wide master switch on a business date. */
export async function orgDinerAppOn(tx: Tx, orgId: string, onDate: string = toBusinessDate()): Promise<boolean> {
  const book = await loadRuleBook(tx, orgId, ['customer.app_enabled']);
  return book.valueOn('customer.app_enabled', onDate).flag();
}

/** The store's own two conditions: its switch is on and its POS runs. */
export function storeAllowsDiner(store: { posMode: string | undefined; dinerAppEnabled: boolean }): boolean {
  return store.dinerAppEnabled && POS_RUNS.has(store.posMode ?? 'off');
}

/** The full test: the org switch AND the store's switch AND the POS mode. */
export async function dinerAppOnForStore(tx: Tx, orgId: string, store: { posMode: string | undefined; dinerAppEnabled: boolean }, onDate: string = toBusinessDate()): Promise<boolean> {
  return storeAllowsDiner(store) && (await orgDinerAppOn(tx, orgId, onDate));
}
