'use server';

/**
 * T-529 R2 - a server's phone asks for a refill or confirms a table's head count (row 447). No pairing, online only: each call is the T-524 function with
 * `pairingId: null`, which authorizes `request_pos_refill` / `confirm_pos_heads` at the store and owns every refusal sentence. ⛔ No rule here.
 * The tablet does NOT use these: it sends `refill.requested` through the outbox. A domain refusal comes back as a RESULT, never a thrown error.
 */
import { can } from '@shareat/auth';
import { acknowledgeDinerCall, addLines, closeDinerBillRequest, confirmDinerGriller, confirmDinerRequest, declineDinerGriller, dinerServiceCounts, listDinerServiceForPos, confirmHeads, correctHeads, declineDinerRequest, decideChange, dinerRequestCounts, listChangePackages, listDinerRequestsForPos, previewChange, loadStoreMenu, requestChange, requestRefill, unlockHeads } from '@shareat/domain';
import { requireActor } from '@/lib/session';
import { actionErrorMessage } from '@/lib/constraint-messages';
import { withOrgPrincipal } from '../../expenses/lib';
import { actionStore } from '../_shell/action-store';

const ROUTE = '/pos/refills';

export type WriteResult = { ok: true; wrote: boolean } | { ok: false; error: string };

export async function requestRefillAction(input: { storeId: string; sessionId: string; lines: { lineId: string; menuItemId: string; qty: number; optionValueIds?: string[]; note?: string }[] }): Promise<WriteResult> {
  const actor = await requireActor(ROUTE);
  try {
    const store = await actionStore(actor, input?.storeId);
    if ('error' in store) return { ok: false, error: store.error };
    const at = new Date();
    const lines = (Array.isArray(input.lines) ? input.lines : []).map((l) => ({ lineId: l.lineId, menuItemId: l.menuItemId, qty: l.qty, addedAtDevice: at, ...(l.optionValueIds ? { optionValueIds: l.optionValueIds } : {}), ...(l.note ? { note: l.note } : {}) }));
    const r = await withOrgPrincipal(actor.orgId, (tx) => requestRefill(tx, actor, { storeId: store.storeId, pairingId: null, sessionId: input.sessionId, lines }));
    return { ok: true, wrote: r.wrote };
  } catch (err) {
    return { ok: false, error: actionErrorMessage(err, 'requestRefillAction') };
  }
}

export async function confirmHeadsAction(input: { storeId: string; sessionId: string; headsServer: number }): Promise<WriteResult> {
  const actor = await requireActor(ROUTE);
  try {
    const store = await actionStore(actor, input?.storeId);
    if ('error' in store) return { ok: false, error: store.error };
    const r = await withOrgPrincipal(actor.orgId, (tx) => confirmHeads(tx, actor, { storeId: store.storeId, pairingId: null, sessionId: input.sessionId, headsServer: input.headsServer }));
    return { ok: true, wrote: r.wrote };
  } catch (err) {
    return { ok: false, error: actionErrorMessage(err, 'confirmHeadsAction') };
  }
}

/** T-681 H1 - the cashier corrects the guest count of a counted table (up or down). Online only; the domain judges `record_sale`, the 8-character reason and the package rules, and audits it. */
export async function correctHeadsAction(input: { storeId: string; sessionId: string; heads: number; reason: string }): Promise<WriteResult> {
  const actor = await requireActor('/pos');
  try {
    const store = await actionStore(actor, input?.storeId);
    if ('error' in store) return { ok: false, error: store.error };
    const r = await withOrgPrincipal(actor.orgId, (tx) => correctHeads(tx, actor, { storeId: store.storeId, pairingId: null, sessionId: input.sessionId, heads: input.heads, reason: input.reason }));
    return { ok: true, wrote: r.wrote };
  } catch (err) {
    return { ok: false, error: actionErrorMessage(err, 'correctHeadsAction') };
  }
}

/**
 * T-671 S1 - a manager opens the bill of a table no server has counted heads for (the lock is v1's `pending_verification`). Online only. The till names the store; the domain judges `record_sale`, the
 * reason and the manager's PIN (not needed when the signed-in person may approve), and audits `pos.heads_unlocked`.
 */
export async function unlockHeadsAction(input: { storeId: string; sessionId: string; reason: string; pin?: string }): Promise<WriteResult> {
  const actor = await requireActor('/pos');
  try {
    const store = await actionStore(actor, input?.storeId);
    if ('error' in store) return { ok: false, error: store.error };
    const pin = typeof input.pin === 'string' && input.pin !== '' ? { approval: { pin: input.pin } } : {};
    const r = await withOrgPrincipal(actor.orgId, (tx) => unlockHeads(tx, actor, { storeId: store.storeId, pairingId: null, sessionId: input.sessionId, reason: input.reason, ...pin }));
    return { ok: true, wrote: r.wrote };
  } catch (err) {
    return { ok: false, error: actionErrorMessage(err, 'unlockHeadsAction') };
  }
}

/**
 * T-671 S5 - a server's phone adds ADD-ONS to an open table (v1's AddonsPOSModal). The same `addLines` as the till (no new path), `pairingId: null`, online only. The domain judges
 * `request_pos_refill` (a person without `record_sale`), re-prices every line, refuses a package ("A package is sold at the till") and a sold-out item, and owns every sentence.
 */
export async function addAddonsAction(input: { storeId: string; sessionId: string; lines: { lineId: string; menuItemId: string; variantId?: string; qty: number; optionValueIds?: string[]; note?: string }[] }): Promise<WriteResult> {
  const actor = await requireActor(ROUTE);
  try {
    const store = await actionStore(actor, input?.storeId);
    if ('error' in store) return { ok: false, error: store.error };
    const at = new Date();
    const lines = (Array.isArray(input.lines) ? input.lines : []).map((l) => ({ lineId: l.lineId, menuItemId: l.menuItemId, qty: l.qty, addedAtDevice: at, ...(l.variantId ? { variantId: l.variantId } : {}), ...(l.optionValueIds ? { optionValueIds: l.optionValueIds } : {}), ...(l.note ? { note: l.note } : {}) }));
    const r = await withOrgPrincipal(actor.orgId, (tx) => addLines(tx, actor, { storeId: store.storeId, pairingId: null, sessionId: input.sessionId, lines }));
    return { ok: true, wrote: r.wrote };
  } catch (err) {
    return { ok: false, error: actionErrorMessage(err, 'addAddonsAction') };
  }
}

/** T-671 S5 - the store menu (with prices) for the phone's add-on picker. Needs `request_pos_refill` or `record_sale` at the store; the phone has no snapshot. Packages are dropped on the screen, and refused by `addLines` anyway. */
export async function addonMenuAction(input: { storeId: string }): Promise<{ ok: true; menu: unknown } | { ok: false; error: string }> {
  const actor = await requireActor(ROUTE);
  try {
    const store = await actionStore(actor, input?.storeId);
    if ('error' in store) return { ok: false, error: store.error };
    const at = { storeId: store.storeId };
    const menu = await withOrgPrincipal(actor.orgId, async (tx) => ((await can(tx, actor, 'request_pos_refill', at)) || (await can(tx, actor, 'record_sale', at)) ? (await loadStoreMenu(tx, actor.orgId, store.storeId, undefined, { showWithdrawnStore: true })).menu : null));
    if (!menu) return { ok: false, error: 'You do not have access to this store.' };
    return { ok: true, menu: JSON.parse(JSON.stringify(menu)) as unknown };
  } catch (err) {
    return { ok: false, error: actionErrorMessage(err, 'addonMenuAction') };
  }
}

/**
 * T-681 S3+S4 - a server asks the cashier to change a table's guest count or package (v1's Request Change). Online only. The domain judges `request_pos_refill`, the reason, one pending per kind per table,
 * and audits it. Nothing about the table changes until a cashier approves.
 */
export async function requestChangeAction(input: { storeId: string; sessionId: string; kind: 'heads' | 'package'; heads?: number; variantId?: string; reasonKey: string; reasonNote?: string }): Promise<WriteResult> {
  const actor = await requireActor(ROUTE);
  try {
    const store = await actionStore(actor, input?.storeId);
    if ('error' in store) return { ok: false, error: store.error };
    const r = await withOrgPrincipal(actor.orgId, (tx) => requestChange(tx, actor, { storeId: store.storeId, sessionId: input.sessionId, kind: input.kind, ...(input.heads !== undefined ? { heads: input.heads } : {}), ...(input.variantId ? { variantId: input.variantId } : {}), reasonKey: input.reasonKey, ...(input.reasonNote ? { reasonNote: input.reasonNote } : {}) }));
    return { ok: true, wrote: r.wrote };
  } catch (err) {
    return { ok: false, error: actionErrorMessage(err, 'requestChangeAction') };
  }
}

/** T-681 S3+S4 - the cashier approves or rejects a pending change request. Online only. The domain judges `record_sale`, applies the change in one transaction (a failure leaves the request pending) and audits it. */
export async function decideChangeAction(input: { storeId: string; requestId: string; decision: 'approve' | 'reject' }): Promise<WriteResult> {
  const actor = await requireActor('/pos');
  try {
    const store = await actionStore(actor, input?.storeId);
    if ('error' in store) return { ok: false, error: store.error };
    const r = await withOrgPrincipal(actor.orgId, (tx) => decideChange(tx, actor, { storeId: store.storeId, requestId: input.requestId, decision: input.decision }));
    return { ok: true, wrote: r.wrote };
  } catch (err) {
    return { ok: false, error: actionErrorMessage(err, 'decideChangeAction') };
  }
}

/** T-681 audit H1 - what approving would do, read before the cashier confirms: a refusal sentence, or the plain lines of what would be dropped. Writes nothing. */
export async function previewChangeAction(input: { storeId: string; requestId: string }): Promise<{ ok: true; blocked: string | null; notes: string[] } | { ok: false; error: string }> {
  const actor = await requireActor('/pos');
  try {
    const store = await actionStore(actor, input?.storeId);
    if ('error' in store) return { ok: false, error: store.error };
    const r = await withOrgPrincipal(actor.orgId, (tx) => previewChange(tx, actor, { storeId: store.storeId, requestId: input.requestId }));
    return { ok: true, blocked: r.blocked, notes: r.notes };
  } catch (err) {
    return { ok: false, error: actionErrorMessage(err, 'previewChangeAction') };
  }
}

/** T-681 S4 - the packages on sale at this store right now, for the Package tab of Request change. */
export async function changePackagesAction(input: { storeId: string }): Promise<{ ok: true; packages: { variantId: string; name: string; amount: string | null; bundleHeads: number | null }[] } | { ok: false; error: string }> {
  const actor = await requireActor(ROUTE);
  try {
    const store = await actionStore(actor, input?.storeId);
    if ('error' in store) return { ok: false, error: store.error };
    return { ok: true, packages: await withOrgPrincipal(actor.orgId, (tx) => listChangePackages(tx, actor, { storeId: store.storeId })) };
  } catch (err) {
    return { ok: false, error: actionErrorMessage(err, 'changePackagesAction') };
  }
}

/** T-723 - the "From phones" queue: what the tables asked for on their phones and no server has answered yet, plus how many wait per table. Online only; the domain judges the right to see it. */
export type PhoneRequestRow = { id: string; sessionId: string; tableLabel: string; kind: 'addon' | 'refill'; lines: { name: string; variantLabel: string | null; optionNames: readonly string[]; qty: number }[]; createdAt: string; expiresAt: string };
export async function listPhoneRequestsAction(input: { storeId: string }): Promise<{ ok: true; rows: PhoneRequestRow[]; counts: Record<string, number> } | { ok: false; error: string }> {
  const actor = await requireActor(ROUTE);
  try {
    const store = await actionStore(actor, input?.storeId);
    if ('error' in store) return { ok: false, error: store.error };
    return await withOrgPrincipal(actor.orgId, async (tx) => {
      const rows = await listDinerRequestsForPos(tx, actor, { storeId: store.storeId, pairingId: null });
      const counts = await dinerRequestCounts(tx, actor, { storeId: store.storeId });
      return { ok: true as const, rows: rows.map((r) => ({ ...r, lines: r.lines.map((l) => ({ name: l.name, variantLabel: l.variantLabel, optionNames: l.optionNames, qty: l.qty })) })), counts };
    });
  } catch (err) {
    return { ok: false, error: actionErrorMessage(err, 'listPhoneRequestsAction') };
  }
}

/** T-723 - confirm a phone order: the lines are added to the table's bill now (the same path as typing them), priced by the store. */
export async function confirmPhoneRequestAction(input: { storeId: string; requestId: string }): Promise<WriteResult> {
  const actor = await requireActor(ROUTE);
  try {
    const store = await actionStore(actor, input?.storeId);
    if ('error' in store) return { ok: false, error: store.error };
    const r = await withOrgPrincipal(actor.orgId, (tx) => confirmDinerRequest(tx, actor, { storeId: store.storeId, pairingId: null, requestId: input.requestId }));
    return { ok: true, wrote: r.wrote };
  } catch (err) {
    return { ok: false, error: actionErrorMessage(err, 'confirmPhoneRequestAction') };
  }
}

/** T-723 - decline a phone order with a reason the table will read on their phone. Nothing is billed. */
export async function declinePhoneRequestAction(input: { storeId: string; requestId: string; reason: string }): Promise<WriteResult> {
  const actor = await requireActor(ROUTE);
  try {
    const store = await actionStore(actor, input?.storeId);
    if ('error' in store) return { ok: false, error: store.error };
    const r = await withOrgPrincipal(actor.orgId, (tx) => declineDinerRequest(tx, actor, { storeId: store.storeId, pairingId: null, requestId: input.requestId, reason: input.reason }));
    return { ok: true, wrote: r.wrote };
  } catch (err) {
    return { ok: false, error: actionErrorMessage(err, 'declinePhoneRequestAction') };
  }
}

/** T-733 - the table service requests of the "From phones" queue: a table's Call staff and Add griller, plus the griller's configured amount (what GrillerConfirm shows) and how many wait per table. */
export type PhoneServiceRow = { id: string; sessionId: string; tableLabel: string; kind: 'call_staff' | 'griller' | 'bill_request'; reasonLabel: string | null; createdAt: string };
export async function listPhoneServiceAction(input: { storeId: string }): Promise<{ ok: true; rows: PhoneServiceRow[]; grillerAmount: string | null; counts: Record<string, number> } | { ok: false; error: string }> {
  const actor = await requireActor(ROUTE);
  try {
    const store = await actionStore(actor, input?.storeId);
    if ('error' in store) return { ok: false, error: store.error };
    return await withOrgPrincipal(actor.orgId, async (tx) => {
      const r = await listDinerServiceForPos(tx, actor, { storeId: store.storeId, pairingId: null });
      const counts = await dinerServiceCounts(tx, actor, { storeId: store.storeId });
      return { ok: true as const, rows: r.rows, grillerAmount: r.grillerAmount, counts };
    });
  } catch (err) {
    return { ok: false, error: actionErrorMessage(err, 'listPhoneServiceAction') };
  }
}

/** T-733 - acknowledge a table's call. Closes it; audited. */
export async function acknowledgePhoneCallAction(input: { storeId: string; requestId: string }): Promise<WriteResult> {
  const actor = await requireActor(ROUTE);
  try {
    const store = await actionStore(actor, input?.storeId);
    if ('error' in store) return { ok: false, error: store.error };
    const r = await withOrgPrincipal(actor.orgId, (tx) => acknowledgeDinerCall(tx, actor, { storeId: store.storeId, pairingId: null, requestId: input.requestId }));
    return { ok: true, wrote: r.wrote };
  } catch (err) {
    return { ok: false, error: actionErrorMessage(err, 'acknowledgePhoneCallAction') };
  }
}

/** T-733 - confirm a table's Add griller (after the server pressed "Griller is set" in GrillerConfirm): the store's griller charge is added to the bill at its configured amount, the same way the till adds it. */
export async function confirmPhoneGrillerAction(input: { storeId: string; requestId: string }): Promise<WriteResult> {
  const actor = await requireActor(ROUTE);
  try {
    const store = await actionStore(actor, input?.storeId);
    if ('error' in store) return { ok: false, error: store.error };
    const r = await withOrgPrincipal(actor.orgId, (tx) => confirmDinerGriller(tx, actor, { storeId: store.storeId, pairingId: null, requestId: input.requestId }));
    return { ok: true, wrote: r.wrote };
  } catch (err) {
    return { ok: false, error: actionErrorMessage(err, 'confirmPhoneGrillerAction') };
  }
}

/** T-733 - decline a table's Add griller with a reason the table reads on their phone. Nothing is billed. */
export async function declinePhoneGrillerAction(input: { storeId: string; requestId: string; reason: string }): Promise<WriteResult> {
  const actor = await requireActor(ROUTE);
  try {
    const store = await actionStore(actor, input?.storeId);
    if ('error' in store) return { ok: false, error: store.error };
    const r = await withOrgPrincipal(actor.orgId, (tx) => declineDinerGriller(tx, actor, { storeId: store.storeId, pairingId: null, requestId: input.requestId, reason: input.reason }));
    return { ok: true, wrote: r.wrote };
  } catch (err) {
    return { ok: false, error: actionErrorMessage(err, 'declinePhoneGrillerAction') };
  }
}

/** T-738 S3 - close a table's bill request by hand, with a reason. Audited. (The sale or a void closes it by itself.) */
export async function closePhoneBillRequestAction(input: { storeId: string; requestId: string; reason: string }): Promise<WriteResult> {
  const actor = await requireActor(ROUTE);
  try {
    const store = await actionStore(actor, input?.storeId);
    if ('error' in store) return { ok: false, error: store.error };
    const r = await withOrgPrincipal(actor.orgId, (tx) => closeDinerBillRequest(tx, actor, { storeId: store.storeId, pairingId: null, requestId: input.requestId, reason: input.reason }));
    return { ok: true, wrote: r.wrote };
  } catch (err) {
    return { ok: false, error: actionErrorMessage(err, 'closePhoneBillRequestAction') };
  }
}
