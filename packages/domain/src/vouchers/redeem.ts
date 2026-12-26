/**
 * T-729 S1/S4 - redeem a voucher at the till, and give it back when an UNPAID bill drops the line. docs/tasks/729-promo-and-complaint-vouchers.md rulings 1, 4, 5.
 *
 * `redeemVoucher` authorizes `record_sale` at the store (the code itself is the authority; no other capability). In ONE transaction it locks the open bill, locks the voucher row,
 * judges it (cancelled, used, expired, wrong store, item off the menu or sold out - each in plain words), adds the free line at a zero price and marks the voucher used. The voucher
 * row lock makes a double redeem a queue: the second cashier reads the first one's answer. The code text is never logged or audited; audits carry the voucher id.
 *
 * The free side (an unpaid line removed, an unpaid table voided) is free.ts.
 */
import { randomUUID } from 'node:crypto';
import { authorize, type Actor } from '@shareat/auth';
import { money } from '@shareat/core/money';
import { posV2Repo, vouchersRepo, type Tx } from '@shareat/db';
import { refuse } from '../shared/refusal';
import { loadStoreMenuWithVersions } from '../menu/load-store-menu';
import { lockOpenSession, lineName, notSoldOnline, offerFor } from '../pos/order';
import { isSoldOut, soldOutToday } from '../pos/sold-out';
import { audit, requireContext, uuidInput } from '../pos/shared';
import { cleanVoucherCode, codeTail, VOUCHER_CODE_SHAPE } from './codes';
import { VOUCHER_SENTENCES as S } from './refusal';

export interface RedeemVoucherInput {
  readonly storeId: string;
  readonly pairingId: string | null;
  readonly sessionId: string;
  readonly code: string;
}

export interface RedeemedVoucher {
  readonly lineId: string;
  readonly voucherId: string;
  readonly lineName: string;
  readonly itemName: string;
}

export async function redeemVoucher(tx: Tx, actor: Actor, input: RedeemVoucherInput): Promise<RedeemedVoucher> {
  await authorize(tx, actor, 'record_sale', { storeId: input.storeId });
  const storeId = uuidInput(input.storeId, 'The store id');
  const sessionId = uuidInput(input.sessionId, 'The table id');
  const pairingId = await requireContext(tx, actor, storeId, input.pairingId, true);
  const code = cleanVoucherCode(input.code);
  if (code === '') throw refuse('voucher: no code', S.NO_CODE);
  if (!VOUCHER_CODE_SHAPE.test(code)) throw refuse('voucher: wrong shape', S.UNKNOWN);

  const session = await lockOpenSession(tx, actor.orgId, storeId, sessionId);
  if (session.priceChannel === 'online') throw notSoldOnline();
  const v = await vouchersRepo.findByCodeForUpdate(tx, actor.orgId, code);
  if (!v) throw refuse('voucher: unknown code', S.UNKNOWN);
  if (v.status === 'cancelled') throw refuse('voucher: cancelled', S.CANCELLED);
  if (v.status === 'used') throw refuse('voucher: already used', S.ALREADY_USED(v.usedStoreName, v.usedAt));
  if (v.expired) throw refuse('voucher: expired', S.EXPIRED(v.expiresAt));
  if (v.storeIds !== null && !v.storeIds.includes(storeId)) throw refuse('voucher: not valid at this store', S.NOT_AT_STORE);

  const at = new Date();
  const menu = (await loadStoreMenuWithVersions(tx, actor.orgId, storeId, at)).menu;
  const listed = menu.menu.items.find((i) => i.id === v.menuItemId);
  if (!listed) {
    const off = menu.menu.notOnPos.find((n) => n.itemId === v.menuItemId);
    const item = await vouchersRepo.getItem(tx, actor.orgId, v.menuItemId);
    throw refuse('voucher: item not on the store menu', S.ITEM_NOT_ON_MENU(off?.name ?? item?.name ?? 'The free item'));
  }
  let found;
  try {
    found = offerFor(menu, v.menuItemId, undefined);
  } catch {
    throw refuse('voucher: item not on sale here', S.ITEM_NOT_ON_MENU(listed.name));
  }
  const sold = await soldOutToday(tx, actor.orgId, storeId, undefined, at);
  if (isSoldOut(sold.marks, found.item.id, found.variant.id)) throw refuse('voucher: item sold out', S.ITEM_SOLD_OUT(found.item.name));

  const lineId = randomUUID();
  const name = `${lineName(found.item, found.variant, [])} — Voucher ${codeTail(code)}`;
  await posV2Repo.insertLines(tx, [
    {
      id: lineId, orgId: actor.orgId, storeId, sessionId: session.id, kind: 'item', menuItemId: found.item.id, menuItemVariantId: found.variant.id, name, qty: 1, unitPrice: money('0'),
      bundleHeads: null, optionValueIds: [], kitchenStationId: found.item.stationId, daypartVersionId: null, note: null, addedBy: actor.personId, addedOnPairingId: pairingId,
      addedAtDevice: at, voucherId: v.id,
    },
  ]);
  // The line exists before the voucher points at it (the FK runs both ways); the status guard in the UPDATE is the last word if anything slipped past the lock.
  if (!(await vouchersRepo.markUsed(tx, actor.orgId, v.id, { storeId, sessionId: session.id, lineId, by: actor.personId }))) {
    throw refuse('voucher: lost the race', S.ALREADY_USED(null, null));
  }
  await audit(tx, actor, 'voucher.redeemed', {
    storeId, entityId: v.id, pairingId, at,
    before: { status: 'active' },
    after: { status: 'used', batchId: v.batchId, reason: v.reason, sessionId: session.id, lineId, itemId: found.item.id },
  });
  await posV2Repo.bumpStateVersion(tx, actor.orgId, storeId);
  return { lineId, voucherId: v.id, lineName: name, itemName: found.item.name };
}
