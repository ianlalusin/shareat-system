'use server';

/**
 * T-766 S1 - the server actions behind Add tablet (the QR panel on the Tablets page). They RETURN their result to the panel instead of redirecting: the QR string exists only in
 * `startTabletLinkAction`'s result and in the panel's memory (C4) - never in a flash, a cookie, a URL or a log.
 *
 * Every action authorizes `pair_pos_tablet` AT THE STORE the request belongs to (the domain functions do it as their first statement); this file only reads the arguments, calls them and words a refusal.
 * The panel is told the request's STATE every 3 seconds (`tabletLinkStatusAction`); the 4-digit match code is never sent to it - the manager types what the tablet shows.
 */
import { revalidatePath } from 'next/cache';
import { refuse } from '@shareat/db';
import { approveTabletLink, createTabletLinkRequest, declineTabletLink, switchClockOn, tabletLinkView, type TabletLinkView } from '@shareat/domain';
import { createFirestoreTerminalDriver } from '@shareat/sync-firestore';
import { requireActor } from '../../../lib/session';
import { errorMessage } from '../../../lib/constraint-messages';
import { withOrgPrincipal } from '../../expenses/lib';

const PAGE = '/settings/tablets';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type StartResult = { readonly ok: true; readonly requestId: string; readonly qr: string; readonly seconds: number } | { readonly ok: false; readonly message: string };
export type StatusResult = { readonly ok: true; readonly view: TabletLinkView } | { readonly ok: false; readonly message: string };
export type ApproveActionResult =
  | { readonly kind: 'approved'; readonly label: string; readonly tabletNo: number }
  | { readonly kind: 'wrong_code'; readonly left: number }
  | { readonly kind: 'cancelled' }
  | { readonly kind: 'late' }
  | { readonly kind: 'error'; readonly message: string };

const asId = (v: unknown, what: string): string => {
  if (typeof v !== 'string' || !UUID.test(v)) throw refuse(`link action: ${what} is not an id`, 'That request is not there any more. Make a new one.');
  return v;
};

export async function startTabletLinkAction(storeId: string): Promise<StartResult> {
  const actor = await requireActor(PAGE);
  try {
    const sid = asId(storeId, 'store');
    const r = await withOrgPrincipal(actor.orgId, (tx) => createTabletLinkRequest(tx, actor, { storeId: sid }));
    return { ok: true, requestId: r.requestId, qr: r.qr, seconds: r.seconds };
  } catch (err) {
    return { ok: false, message: errorMessage(err) };
  }
}

export async function tabletLinkStatusAction(requestId: string): Promise<StatusResult> {
  const actor = await requireActor(PAGE);
  try {
    const id = asId(requestId, 'request');
    return { ok: true, view: await withOrgPrincipal(actor.orgId, (tx) => tabletLinkView(tx, actor, { requestId: id })) };
  } catch (err) {
    return { ok: false, message: errorMessage(err) };
  }
}

export async function approveTabletLinkAction(input: { requestId: string; storeId: string; typedCode: string; label: string; posEnabled: boolean; clockEnabled?: boolean; stockroomEnabled?: boolean }): Promise<ApproveActionResult> {
  const actor = await requireActor(PAGE);
  try {
    // T-766 S2: the approval and (when asked) the Clock switch are ONE transaction: a Clock switch-on the person may not make (no `provision_clock_terminal` at this store) refuses it, and nothing is linked.
    const r = await withOrgPrincipal(actor.orgId, async (tx) => {
      const approved = await approveTabletLink(tx, actor, { requestId: asId(input.requestId, 'request'), storeId: asId(input.storeId, 'store'), typedCode: input.typedCode, label: String(input.label ?? ''), posEnabled: input.posEnabled === true, stockroomEnabled: input.stockroomEnabled === true });
      if (approved.ok && input.clockEnabled === true) await switchClockOn(tx, actor, createFirestoreTerminalDriver(), { pairingId: approved.pairingId });
      return approved;
    });
    if (r.ok) {
      revalidatePath(PAGE); // the table behind the panel shows the new tablet without a client router call
      return { kind: 'approved', label: r.label, tabletNo: r.tabletNo };
    }
    if (r.reason === 'wrong_code') return { kind: 'wrong_code', left: r.left };
    return { kind: r.reason };
  } catch (err) {
    return { kind: 'error', message: errorMessage(err) };
  }
}

export async function declineTabletLinkAction(requestId: string): Promise<{ readonly ok: boolean; readonly message?: string }> {
  const actor = await requireActor(PAGE);
  try {
    await withOrgPrincipal(actor.orgId, (tx) => declineTabletLink(tx, actor, { requestId: asId(requestId, 'request') }));
    return { ok: true };
  } catch (err) {
    return { ok: false, message: errorMessage(err) };
  }
}
