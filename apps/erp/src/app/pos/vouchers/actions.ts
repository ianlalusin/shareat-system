'use server';

/**
 * T-729 S4, T-801 - the cashier's "Voucher" window: check, use and remove a voucher on an open bill. Online only (a code must be checked against the one shared list, so it can
 * never be spent twice), unlike the sale itself which the tablet can queue. Each call is the domain's, which authorizes `record_sale` at the store FIRST and owns
 * every refusal sentence (unknown, cancelled, used, expired, wrong store, item off the menu or sold out). No rule here. A refusal comes back as a RESULT, never a thrown error.
 * The tablet reads the table again after a use or a removal.
 */
import { checkVoucher, redeemVoucher, removeVoucher, type RedeemVoucherInput } from '@shareat/domain';
import { requireActor } from '@/lib/session';
import { actionErrorMessage } from '@/lib/constraint-messages';
import { tabletPairing } from '@/lib/pos-api';
import { withOrgPrincipal } from '../../expenses/lib';
import { actionStore } from '../_shell/action-store';

const ROUTE = '/pos';

export type RedeemVoucherResult = { ok: true; lineName: string } | { ok: false; error: string };

export type CheckVoucherResult = { ok: true; words: string; terms: string | null } | { ok: false; error: string };
export type RemoveVoucherResult = { ok: true } | { ok: false; error: string };

type CodeInput = { storeId: string; sessionId: string; code: string };

/** The domain's input for one till call: the store the actor may work in, and the tablet's pairing when it is that store's. */
async function context(actor: Awaited<ReturnType<typeof requireActor>>, input: CodeInput): Promise<RedeemVoucherInput | { error: string }> {
  const store = await actionStore(actor, input?.storeId);
  if ('error' in store) return { error: store.error };
  const pairing = await tabletPairing();
  const pairingId = pairing && pairing.orgId === actor.orgId && pairing.storeId.toLowerCase() === store.storeId ? pairing.pairingId : null;
  return {
    storeId: store.storeId,
    pairingId,
    sessionId: typeof input?.sessionId === 'string' ? input.sessionId : '',
    code: typeof input?.code === 'string' ? input.code : '',
  };
}

export async function redeemVoucherAction(input: CodeInput): Promise<RedeemVoucherResult> {
  const actor = await requireActor(ROUTE);
  try {
    const call = await context(actor, input);
    if ('error' in call) return { ok: false, error: call.error };
    const r = await withOrgPrincipal(actor.orgId, (tx) => redeemVoucher(tx, actor, call));
    return { ok: true, lineName: r.lineName };
  } catch (err) {
    return { ok: false, error: actionErrorMessage(err, 'redeemVoucherAction') };
  }
}

/** T-801: what the code gives and its terms, judged as using it would be; writes nothing. */
export async function checkVoucherAction(input: CodeInput): Promise<CheckVoucherResult> {
  const actor = await requireActor(ROUTE);
  try {
    const call = await context(actor, input);
    if ('error' in call) return { ok: false, error: call.error };
    const r = await withOrgPrincipal(actor.orgId, (tx) => checkVoucher(tx, actor, call));
    return { ok: true, words: r.words, terms: r.terms };
  } catch (err) {
    return { ok: false, error: actionErrorMessage(err, 'checkVoucherAction') };
  }
}

/** T-801: takes the percent or peso voucher off the open bill; the code can be used again. */
export async function removeVoucherAction(input: { storeId: string; sessionId: string }): Promise<RemoveVoucherResult> {
  const actor = await requireActor(ROUTE);
  try {
    const call = await context(actor, { ...input, code: '' });
    if ('error' in call) return { ok: false, error: call.error };
    await withOrgPrincipal(actor.orgId, (tx) => removeVoucher(tx, actor, { storeId: call.storeId, pairingId: call.pairingId, sessionId: call.sessionId }));
    return { ok: true };
  } catch (err) {
    return { ok: false, error: actionErrorMessage(err, 'removeVoucherAction') };
  }
}
