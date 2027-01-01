/**
 * T-729 S1/S4 + T-801 - use, check and remove a voucher at the till. docs/tasks/729-promo-and-complaint-vouchers.md rulings 1, 4, 5 and docs/tasks/801-voucher-kinds-and-terms.md sections 2 and 3.
 *
 * All three authorize `record_sale` at the store (the code itself is the authority). In ONE transaction the open bill is locked first, then the voucher row, and the voucher is judged
 * (cancelled, used, expired, wrong store, the rules of its kind), every refusal in plain words. Free items add one 0.00 line each, all or nothing; a percent or peso voucher is itself the
 * discount (used, with no line) and `priceSession` works out the amount. The voucher row lock makes a double use a queue. The code text is never logged or audited.
 *
 * The free side of an unpaid line or table is free.ts; the sale's side is bill.ts.
 */
import { randomUUID } from 'node:crypto';
import { authorize, type Actor } from '@shareat/auth';
import { formatMoney, fromCentavos, money, toCentavos } from '@shareat/core/money';
import { posV2Repo, vouchersRepo, type Tx } from '@shareat/db';
import { refuse } from '../shared/refusal';
import { loadStoreMenuWithVersions } from '../menu/load-store-menu';
import { lockOpenSession, lineName, notSoldOnline, offerFor } from '../pos/order';
import { givesWords, voucherLabel, type PriceVoucherInput } from '../pos/price';
import { priceBill, loadLiveLoyalty } from '../pos/sale';
import { isSoldOut, soldOutToday } from '../pos/sold-out';
import { audit, loadLiveCharges, loadLiveLines, requireContext, uuidInput, type PosDeps } from '../pos/shared';
import { cleanVoucherCode, codeTail, VOUCHER_CODE_SHAPE } from './codes';
import { auditFreed } from './free';
import { VOUCHER_SENTENCES as S } from './refusal';
import { fillTerms } from './terms-text';

export interface RedeemVoucherInput {
  readonly storeId: string;
  readonly pairingId: string | null;
  readonly sessionId: string;
  readonly code: string;
}

export interface RedeemedVoucher {
  readonly voucherId: string;
  readonly gives: 'items' | 'percent' | 'fixed';
  /** The first free line; null for a percent or peso voucher. */
  readonly lineId: string | null;
  readonly lineIds: string[];
  readonly lineName: string;
  readonly itemName: string;
}

export interface CheckedVoucher {
  readonly gives: 'items' | 'percent' | 'fixed';
  readonly words: string;
  readonly terms: string | null;
  readonly expiresAt: Date;
}

interface FreeLine {
  readonly menuItemId: string;
  readonly variantId: string;
  readonly name: string;
  readonly itemName: string;
  readonly stationId: string | null;
  readonly qty: number;
}

/** The judgement both Check and Use run. Takes the table lock, then the voucher's; writes nothing. */
async function judge(tx: Tx, actor: Actor, input: RedeemVoucherInput, deps: PosDeps | undefined) {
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
  const base = { storeId, session, pairingId, code, v, at };
  if (v.gives !== 'items') {
    const price: PriceVoucherInput = { kind: v.gives, value: v.value!, maxOff: v.maxOff, minBill: v.minBill };
    const lines = await loadLiveLines(tx, actor.orgId, storeId, session.id);
    if (lines.some((l) => l.discounts.some((d) => d.kind === 'senior' || d.kind === 'pwd'))) throw refuse('voucher: senior/PWD bill', S.SENIOR_BILL);
    if (await vouchersRepo.moneyVoucherOfSession(tx, actor.orgId, session.id)) throw refuse('voucher: bill already has one', S.ONE_PER_BILL);
    if (v.minBill) {
      const charges = await loadLiveCharges(tx, actor.orgId, storeId, session.id);
      const { priced } = await priceBill(tx, actor.orgId, storeId, await posV2Repo.getOrgTaxType(tx, actor.orgId), lines, charges, deps, undefined, await loadLiveLoyalty(tx, actor.orgId, session.id));
      const goods = toCentavos(priced.subtotal) - toCentavos(priced.discountTotal);
      if (goods < toCentavos(money(v.minBill))) throw refuse('voucher: below minimum', S.BELOW_MINIMUM(formatMoney(money(v.minBill)), formatMoney(fromCentavos(goods))));
    }
    return { ...base, kind: 'money' as const, price, words: givesWords({ gives: v.gives, value: v.value!, maxOff: v.maxOff }) };
  }

  const items = await vouchersRepo.listBatchItems(tx, actor.orgId, v.batchId);
  if (items.length === 0) throw refuse('voucher: batch without items', S.NO_ITEMS);
  const menu = (await loadStoreMenuWithVersions(tx, actor.orgId, storeId, at)).menu;
  const sold = await soldOutToday(tx, actor.orgId, storeId, undefined, at);
  const free: FreeLine[] = items.map((i) => {
    const listed = menu.menu.items.find((m) => m.id === i.menuItemId);
    if (!listed) {
      const off = menu.menu.notOnPos.find((n) => n.itemId === i.menuItemId);
      throw refuse('voucher: item not on the store menu', S.ITEM_NOT_ON_MENU(off?.name ?? i.name));
    }
    let found;
    try {
      found = offerFor(menu, i.menuItemId, undefined);
    } catch {
      throw refuse('voucher: item not on sale here', S.ITEM_NOT_ON_MENU(listed.name));
    }
    if (isSoldOut(sold.marks, found.item.id, found.variant.id)) throw refuse('voucher: item sold out', S.ITEM_SOLD_OUT(found.item.name));
    return { menuItemId: found.item.id, variantId: found.variant.id, name: lineName(found.item, found.variant, []), itemName: found.item.name, stationId: found.item.stationId, qty: i.qty };
  });
  return { ...base, kind: 'items' as const, free, words: givesWords({ gives: 'items', items }) };
}

/** Read-only: what the code gives and its terms, judged exactly as using it. */
export async function checkVoucher(tx: Tx, actor: Actor, input: RedeemVoucherInput, deps?: PosDeps): Promise<CheckedVoucher> {
  const j = await judge(tx, actor, input, deps);
  return { gives: j.v.gives, words: j.words, terms: fillTerms(j.v.terms, { expiresAt: j.v.expiresAt, minBill: j.v.minBill }), expiresAt: j.v.expiresAt };
}

export async function redeemVoucher(tx: Tx, actor: Actor, input: RedeemVoucherInput, deps?: PosDeps): Promise<RedeemedVoucher> {
  const j = await judge(tx, actor, input, deps);
  const { storeId, session, pairingId, v, at } = j;

  const lineIds: string[] = [];
  if (j.kind === 'items') {
    const tail = codeTail(j.code);
    await posV2Repo.insertLines(
      tx,
      j.free.map((f) => {
        const id = randomUUID();
        lineIds.push(id);
        return {
          id, orgId: actor.orgId, storeId, sessionId: session.id, kind: 'item' as const, menuItemId: f.menuItemId, menuItemVariantId: f.variantId, name: `${f.name} — Voucher ${tail}`, qty: f.qty, unitPrice: money('0'),
          bundleHeads: null, optionValueIds: [], kitchenStationId: f.stationId, daypartVersionId: null, note: null, addedBy: actor.personId, addedOnPairingId: pairingId,
          addedAtDevice: at, voucherId: v.id,
        };
      }),
    );
  }
  // The lines exist before the voucher points at one (the FK runs both ways); the status guard in the UPDATE is the last word if anything slipped past the lock.
  if (!(await vouchersRepo.markUsed(tx, actor.orgId, v.id, { storeId, sessionId: session.id, lineId: lineIds[0] ?? null, by: actor.personId }))) {
    throw refuse('voucher: lost the race', S.ALREADY_USED(null, null));
  }
  await audit(tx, actor, 'voucher.redeemed', {
    storeId, entityId: v.id, pairingId, at,
    before: { status: 'active' },
    after: {
      status: 'used', batchId: v.batchId, reason: v.reason, gives: v.gives, sessionId: session.id, lineId: lineIds[0] ?? null,
      ...(j.kind === 'items' ? { lineIds, itemIds: j.free.map((f) => f.menuItemId) } : {}),
    },
  });
  await posV2Repo.bumpStateVersion(tx, actor.orgId, storeId);
  const label = j.kind === 'money' ? voucherLabel(j.price) : `${j.free[0]!.name} — Voucher ${codeTail(j.code)}`;
  return { voucherId: v.id, gives: v.gives, lineId: lineIds[0] ?? null, lineIds, lineName: label, itemName: j.kind === 'money' ? j.words : j.free.map((f) => f.itemName).join(', ') };
}

/** Takes the money voucher off an OPEN bill; it is active again. Nothing on the bill: nothing happens. Free-item vouchers come off with their lines. */
export async function removeVoucher(tx: Tx, actor: Actor, input: { storeId: string; pairingId: string | null; sessionId: string }): Promise<{ wrote: boolean }> {
  await authorize(tx, actor, 'record_sale', { storeId: input.storeId });
  const storeId = uuidInput(input.storeId, 'The store id');
  const sessionId = uuidInput(input.sessionId, 'The table id');
  const pairingId = await requireContext(tx, actor, storeId, input.pairingId, true);
  const session = await lockOpenSession(tx, actor.orgId, storeId, sessionId);
  const v = await vouchersRepo.moneyVoucherOfSession(tx, actor.orgId, session.id);
  if (!v) return { wrote: false };
  await vouchersRepo.freeUsed(tx, actor.orgId, { voucherId: v.voucherId });
  await auditFreed(tx, actor, [{ voucherId: v.voucherId, storeId, sessionId: session.id, lineId: null }], 'removed', new Date(), pairingId);
  await posV2Repo.bumpStateVersion(tx, actor.orgId, storeId);
  return { wrote: true };
}
