'use server';

/**
 * T-729 S4 - the cashier's "Voucher" button: redeem one promo or complaint code on an open bill. Online only (a code must be checked against the one shared list, so it can
 * never be spent twice), unlike the sale itself which the tablet can queue. The call is the domain's `redeemVoucher`, which authorizes `record_sale` at the store FIRST and owns
 * every refusal sentence (unknown, cancelled, used, expired, wrong store, item off the menu or sold out). No rule here. A refusal comes back as a RESULT, never a thrown error.
 * The new free line shows on the tablet at its next state read.
 */
import { redeemVoucher } from '@shareat/domain';
import { requireActor } from '@/lib/session';
import { actionErrorMessage } from '@/lib/constraint-messages';
import { tabletPairing } from '@/lib/pos-api';
import { withOrgPrincipal } from '../../expenses/lib';
import { actionStore } from '../_shell/action-store';

const ROUTE = '/pos';

export type RedeemVoucherResult = { ok: true; lineName: string } | { ok: false; error: string };

export async function redeemVoucherAction(input: { storeId: string; sessionId: string; code: string }): Promise<RedeemVoucherResult> {
  const actor = await requireActor(ROUTE);
  try {
    const store = await actionStore(actor, input?.storeId);
    if ('error' in store) return { ok: false, error: store.error };
    const pairing = await tabletPairing();
    const pairingId = pairing && pairing.orgId === actor.orgId && pairing.storeId.toLowerCase() === store.storeId ? pairing.pairingId : null;
    const r = await withOrgPrincipal(actor.orgId, (tx) =>
      redeemVoucher(tx, actor, {
        storeId: store.storeId,
        pairingId,
        sessionId: typeof input?.sessionId === 'string' ? input.sessionId : '',
        code: typeof input?.code === 'string' ? input.code : '',
      }),
    );
    return { ok: true, lineName: r.lineName };
  } catch (err) {
    return { ok: false, error: actionErrorMessage(err, 'redeemVoucherAction') };
  }
}
