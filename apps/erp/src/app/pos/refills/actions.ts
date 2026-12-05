'use server';

/**
 * T-529 R2 - a server's phone asks for a refill or confirms a table's head count (row 447). No pairing, online only: each call is the T-524 function with
 * `pairingId: null`, which authorizes `request_pos_refill` / `confirm_pos_heads` at the store and owns every refusal sentence. ⛔ No rule here.
 * The tablet does NOT use these: it sends `refill.requested` through the outbox. A domain refusal comes back as a RESULT, never a thrown error.
 */
import { can } from '@shareat/auth';
import { addLines, confirmHeads, correctHeads, loadStoreMenu, requestRefill, unlockHeads } from '@shareat/domain';
import { requireActor } from '@/lib/session';
import { errorMessage } from '@/lib/constraint-messages';
import { withOrgPrincipal } from '../../expenses/lib';
import { actionStore } from '../_shell/action-store';

const ROUTE = '/pos/refills';

export type WriteResult = { ok: true; wrote: boolean } | { ok: false; error: string };

export async function requestRefillAction(input: { storeId: string; sessionId: string; lines: { lineId: string; menuItemId: string; qty: number; optionValueIds?: string[]; note?: string }[] }): Promise<WriteResult> {
  const actor = await requireActor(ROUTE);
  const store = await actionStore(actor, input?.storeId);
  if ('error' in store) return { ok: false, error: store.error };
  try {
    const at = new Date();
    const lines = (Array.isArray(input.lines) ? input.lines : []).map((l) => ({ lineId: l.lineId, menuItemId: l.menuItemId, qty: l.qty, addedAtDevice: at, ...(l.optionValueIds ? { optionValueIds: l.optionValueIds } : {}), ...(l.note ? { note: l.note } : {}) }));
    const r = await withOrgPrincipal(actor.orgId, (tx) => requestRefill(tx, actor, { storeId: store.storeId, pairingId: null, sessionId: input.sessionId, lines }));
    return { ok: true, wrote: r.wrote };
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
}

export async function confirmHeadsAction(input: { storeId: string; sessionId: string; headsServer: number }): Promise<WriteResult> {
  const actor = await requireActor(ROUTE);
  const store = await actionStore(actor, input?.storeId);
  if ('error' in store) return { ok: false, error: store.error };
  try {
    const r = await withOrgPrincipal(actor.orgId, (tx) => confirmHeads(tx, actor, { storeId: store.storeId, pairingId: null, sessionId: input.sessionId, headsServer: input.headsServer }));
    return { ok: true, wrote: r.wrote };
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
}

/** T-681 H1 - the cashier corrects the guest count of a counted table (up or down). Online only; the domain judges `record_sale`, the 8-character reason and the package rules, and audits it. */
export async function correctHeadsAction(input: { storeId: string; sessionId: string; heads: number; reason: string }): Promise<WriteResult> {
  const actor = await requireActor('/pos');
  const store = await actionStore(actor, input?.storeId);
  if ('error' in store) return { ok: false, error: store.error };
  try {
    const r = await withOrgPrincipal(actor.orgId, (tx) => correctHeads(tx, actor, { storeId: store.storeId, pairingId: null, sessionId: input.sessionId, heads: input.heads, reason: input.reason }));
    return { ok: true, wrote: r.wrote };
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
}

/**
 * T-671 S1 - a manager opens the bill of a table no server has counted heads for (the lock is v1's `pending_verification`). Online only. The till names the store; the domain judges `record_sale`, the
 * reason and the manager's PIN (not needed when the signed-in person may approve), and audits `pos.heads_unlocked`.
 */
export async function unlockHeadsAction(input: { storeId: string; sessionId: string; reason: string; pin?: string }): Promise<WriteResult> {
  const actor = await requireActor('/pos');
  const store = await actionStore(actor, input?.storeId);
  if ('error' in store) return { ok: false, error: store.error };
  try {
    const pin = typeof input.pin === 'string' && input.pin !== '' ? { approval: { pin: input.pin } } : {};
    const r = await withOrgPrincipal(actor.orgId, (tx) => unlockHeads(tx, actor, { storeId: store.storeId, pairingId: null, sessionId: input.sessionId, reason: input.reason, ...pin }));
    return { ok: true, wrote: r.wrote };
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
}

/**
 * T-671 S5 - a server's phone adds ADD-ONS to an open table (v1's AddonsPOSModal). The same `addLines` as the till (no new path), `pairingId: null`, online only. The domain judges
 * `request_pos_refill` (a person without `record_sale`), re-prices every line, refuses a package ("A package is sold at the till") and a sold-out item, and owns every sentence.
 */
export async function addAddonsAction(input: { storeId: string; sessionId: string; lines: { lineId: string; menuItemId: string; variantId?: string; qty: number; optionValueIds?: string[]; note?: string }[] }): Promise<WriteResult> {
  const actor = await requireActor(ROUTE);
  const store = await actionStore(actor, input?.storeId);
  if ('error' in store) return { ok: false, error: store.error };
  try {
    const at = new Date();
    const lines = (Array.isArray(input.lines) ? input.lines : []).map((l) => ({ lineId: l.lineId, menuItemId: l.menuItemId, qty: l.qty, addedAtDevice: at, ...(l.variantId ? { variantId: l.variantId } : {}), ...(l.optionValueIds ? { optionValueIds: l.optionValueIds } : {}), ...(l.note ? { note: l.note } : {}) }));
    const r = await withOrgPrincipal(actor.orgId, (tx) => addLines(tx, actor, { storeId: store.storeId, pairingId: null, sessionId: input.sessionId, lines }));
    return { ok: true, wrote: r.wrote };
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
}

/** T-671 S5 - the store menu (with prices) for the phone's add-on picker. Needs `request_pos_refill` or `record_sale` at the store; the phone has no snapshot. Packages are dropped on the screen, and refused by `addLines` anyway. */
export async function addonMenuAction(input: { storeId: string }): Promise<{ ok: true; menu: unknown } | { ok: false; error: string }> {
  const actor = await requireActor(ROUTE);
  const store = await actionStore(actor, input?.storeId);
  if ('error' in store) return { ok: false, error: store.error };
  try {
    const at = { storeId: store.storeId };
    const menu = await withOrgPrincipal(actor.orgId, async (tx) => ((await can(tx, actor, 'request_pos_refill', at)) || (await can(tx, actor, 'record_sale', at)) ? (await loadStoreMenu(tx, actor.orgId, store.storeId, undefined, { showWithdrawnStore: true })).menu : null));
    if (!menu) return { ok: false, error: 'You do not have access to this store.' };
    return { ok: true, menu: JSON.parse(JSON.stringify(menu)) as unknown };
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
}
