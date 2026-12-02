'use server';

/**
 * T-529 R1 + T-668 - the Kitchen tab's writes: serve a line (everything still to serve, or a quantity), cancel what is still to serve on a line with a reason, or serve a
 * whole card ("Mark all served"). A kitchen browser has no pairing and works online only (A9), so each call is the T-524 domain function with `pairingId: null`, which
 * authorizes `serve_pos_ticket` at the store. ⛔ No rule is re-implemented here.
 * A domain refusal comes back as a RESULT with the domain's own sentence (the caller is a client component, which must not see a thrown error).
 */
import { cancelLineRemaining, grantLineApproval, LINE_ACTION_NEEDS_PIN, listRecentlyServed, recallLine, serveLine } from '@shareat/domain';
import { requireActor } from '@/lib/session';
import { errorMessage } from '@/lib/constraint-messages';
import { withOrgPrincipal } from '../../expenses/lib';
import { actionStore } from '../_shell/action-store';

const ROUTE = '/pos/kitchen';
/** More lines than one card can hold. A guard on the request, not a business setting. */
const MAX_LINES = 200;

export type ServeResult = { ok: true; wrote: boolean } | { ok: false; error: string };
export type CancelResult = { ok: true; wrote: boolean } | { ok: false; error: string; /** The store asks a manager PIN for a line cancel and none was sent: the dialog shows the PIN box and asks again. */ needsPin?: true };
export interface ServeAllResult {
  ok: boolean;
  saved: string[];
  alreadyServed: string[];
  failed: { lineId: string; error: string }[];
}

/** `qty` (T-668): how many to serve now; omitted = everything still to serve. The domain refuses 0 and more than is left, in plain words. */
export async function serveLineAction(input: { storeId: string; lineId: string; qty?: number }): Promise<ServeResult> {
  const actor = await requireActor(ROUTE);
  const store = await actionStore(actor, input?.storeId);
  if ('error' in store) return { ok: false, error: store.error };
  try {
    const r = await withOrgPrincipal(actor.orgId, (tx) =>
      serveLine(tx, actor, { storeId: store.storeId, pairingId: null, lineId: input.lineId, servedAtDevice: new Date(), ...(input.qty === undefined ? {} : { qty: input.qty }) }),
    );
    return { ok: true, wrote: r.wrote };
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
}

/**
 * T-668 - cancel what is still to serve on a line ("Kitchen staff, reason required"; the part already served stays on the bill). When the store's manager-PIN setting for
 * line actions is on, the dialog sends `pin`: the manager's approval is asked here (`grantLineApproval` charges and commits a wrong PIN in its own transaction) and then
 * rides into the cancel. With no PIN the domain's own "A manager PIN is needed" sentence comes back with `needsPin`, so the dialog can show the PIN box and ask again.
 */
export async function cancelLineAction(input: { storeId: string; lineId: string; reason: string; pin?: string }): Promise<CancelResult> {
  const actor = await requireActor(ROUTE);
  const store = await actionStore(actor, input?.storeId);
  if ('error' in store) return { ok: false, error: store.error };
  try {
    const pin = typeof input.pin === 'string' ? input.pin : '';
    const approval = pin === ''
      ? undefined
      : await withOrgPrincipal(actor.orgId, (tx) => grantLineApproval(tx, actor, { storeId: store.storeId, pairingId: null, pin, action: 'line.cancelled', targetId: input.lineId }));
    const r = await withOrgPrincipal(actor.orgId, (tx) =>
      cancelLineRemaining(tx, actor, { storeId: store.storeId, pairingId: null, lineId: input.lineId, reason: input.reason, ...(approval ? { approval } : {}) }),
    );
    return { ok: true, wrote: r.wrote };
  } catch (err) {
    const error = errorMessage(err);
    return error === LINE_ACTION_NEEDS_PIN ? { ok: false, error, needsPin: true } : { ok: false, error };
  }
}

/** One `serveLine` per line, each in its OWN transaction: a refusal on one line never undoes another. Every list keeps the order of `lineIds`. Serves what is still to serve on each. */
export async function serveAllAction(input: { storeId: string; lineIds: string[] }): Promise<ServeAllResult> {
  const actor = await requireActor(ROUTE);
  const out: ServeAllResult = { ok: true, saved: [], alreadyServed: [], failed: [] };
  const lineIds = Array.isArray(input?.lineIds) ? input.lineIds.filter((l): l is string => typeof l === 'string').slice(0, MAX_LINES) : [];
  const store = await actionStore(actor, input?.storeId);
  if ('error' in store) return { ok: false, saved: [], alreadyServed: [], failed: lineIds.map((lineId) => ({ lineId, error: store.error })) };
  for (const lineId of lineIds) {
    try {
      const r = await withOrgPrincipal(actor.orgId, (tx) => serveLine(tx, actor, { storeId: store.storeId, pairingId: null, lineId, servedAtDevice: new Date() }));
      (r.wrote ? out.saved : out.alreadyServed).push(lineId);
    } catch (err) {
      out.failed.push({ lineId, error: errorMessage(err) });
    }
  }
  out.ok = out.failed.length === 0;
  return out;
}

/** T-671 S4 - one row of the Recently served view (what `listRecentlyServed` returns, dates as ISO text). */
export interface ServedTicket {
  lineId: string;
  sessionId: string;
  standNumber: number | null;
  standName?: string | null;
  sessionMode: string;
  stationId: string | null;
  /** 'served' or 'cancelled'; `servedAtDevice` / `servedBy` are the time and person of that act. */
  status: 'served' | 'cancelled';
  kind: string;
  name: string;
  qty: number;
  servedAtDevice: string;
  servedBy: string | null;
  isSide?: boolean;
}
export type RecentlyServedResult = { ok: true; tickets: ServedTicket[] } | { ok: false; error: string };

/** T-671 S4 - the lines served in the last 2 hours at this store, newest first. Read on demand (the view being opened, then every few seconds while it is open), never in the board's poll. */
export async function recentlyServedAction(input: { storeId: string }): Promise<RecentlyServedResult> {
  const actor = await requireActor(ROUTE);
  const store = await actionStore(actor, input?.storeId);
  if ('error' in store) return { ok: false, error: store.error };
  try {
    const r = await withOrgPrincipal(actor.orgId, (tx) => listRecentlyServed(tx, actor, { storeId: store.storeId }));
    return { ok: true, tickets: r.tickets.map((t) => ({ ...t, servedAtDevice: t.servedAtDevice.toISOString() })) };
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
}

/** T-671 S4 - Recall: put a served line back on the board. Who and when are the signed-in person and now (the domain audits both). */
export async function recallLineAction(input: { storeId: string; lineId: string }): Promise<ServeResult> {
  const actor = await requireActor(ROUTE);
  const store = await actionStore(actor, input?.storeId);
  if ('error' in store) return { ok: false, error: store.error };
  try {
    const r = await withOrgPrincipal(actor.orgId, (tx) => recallLine(tx, actor, { storeId: store.storeId, pairingId: null, lineId: input.lineId }));
    return { ok: true, wrote: r.wrote };
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
}
