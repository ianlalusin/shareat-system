/**
 * T-729 S1 - issue and cancel vouchers (the owner's side). docs/tasks/729-promo-and-complaint-vouchers.md.
 *
 * Every function authorizes `manage_vouchers` FIRST. Audited in the same transaction: ids, counts, reason, expiry - NEVER a code (ruling 4).
 */
import { authorize, type Actor } from '@shareat/auth';
import { auditLogRepo, vouchersRepo, type Tx } from '@shareat/db';
import { refuse } from '../shared/refusal';
import { uuidInput, wholeNumber } from '../pos/shared';
import { money, toCentavos, type Decimal } from '@shareat/core/money';
import { parseDecimalInput } from '../shared/money-input';
import { newVoucherCode, VOUCHER_BATCH_MAX } from './codes';
import { checkTerms } from './terms-text';

export type VoucherReason = 'promo' | 'complaint';

export interface IssueVoucherBatchInput {
  readonly reason: VoucherReason;
  /** The campaign name, or the complaint note. 1 to 120 characters. */
  readonly name: string;
  /** null = every store. */
  readonly storeIds: readonly string[] | null;
  readonly expiresAt: Date;
  readonly count: number;
  readonly gives: 'items' | 'percent' | 'fixed';
  /** 'items' only: 1 to 5 different a-la-carte items. */
  readonly items?: readonly { readonly menuItemId: string; readonly qty: number }[];
  /** A percent (percent) or pesos (fixed), as typed. */
  readonly value?: string;
  /** Pesos; percent only. */
  readonly maxOff?: string | null;
  /** Pesos; percent and fixed only. */
  readonly minBill?: string | null;
  readonly terms?: string | null;
}

const ITEMS_MAX = 5;
const ITEM_QTY_MAX = 10;

const given = (v: unknown): boolean => v !== undefined && v !== null && v !== '';

function positive(raw: unknown, what: string): Decimal<'14,2'> {
  const v = parseDecimalInput(String(raw ?? ''), '14,2', `voucher: ${what}`, what);
  if (toCentavos(money(v)) <= 0n) throw refuse(`voucher: ${what} not above zero`, `${what} must be more than zero.`);
  return v;
}

/** What the batch gives, checked: the fields that go with its kind, and no others. */
async function givesOf(tx: Tx, orgId: string, input: IssueVoucherBatchInput) {
  const money_ = { value: input.value, maxOff: input.maxOff, minBill: input.minBill };
  if (input.gives === 'items') {
    if (Object.values(money_).some(given)) throw refuse('voucher: money fields on free items', 'Free items take no amount, cap or minimum bill.');
    const wanted = input.items ?? [];
    if (wanted.length < 1 || wanted.length > ITEMS_MAX) throw refuse('voucher: item count', `Choose 1 to ${ITEMS_MAX} free items.`);
    const items: { menuItemId: string; qty: number }[] = [];
    for (const w of wanted) {
      const menuItemId = uuidInput(w.menuItemId, 'The free item');
      const qty = wholeNumber(w.qty, { what: 'The quantity of a free item', min: 1, max: ITEM_QTY_MAX });
      const item = await vouchersRepo.getItem(tx, orgId, menuItemId);
      if (!item) throw refuse('voucher: item not found', 'That menu item does not exist.');
      if (item.itemType !== 'a_la_carte') throw refuse('voucher: not a-la-carte', `${item.name} is a ${item.itemType === 'package' ? 'package' : 'refill'}. A voucher gives away single menu items, not a package or a refill.`);
      if (items.some((i) => i.menuItemId === menuItemId)) throw refuse('voucher: item twice', `${item.name} is listed twice. Change its quantity instead.`);
      items.push({ menuItemId, qty });
    }
    return { gives: 'items' as const, items, value: null, maxOff: null, minBill: null };
  }
  if (input.gives !== 'percent' && input.gives !== 'fixed') throw refuse('voucher: bad kind', 'Choose what the voucher gives: free items, a percent off or pesos off.');
  if ((input.items?.length ?? 0) > 0) throw refuse('voucher: items on a money voucher', 'A percent or peso voucher has no free items.');
  const percent = input.gives === 'percent';
  const value = positive(input.value, percent ? 'The percent' : 'The amount off');
  if (percent && toCentavos(money(value)) > 10_000n) throw refuse('voucher: percent over 100', 'The percent must be 100 or less.');
  if (!percent && given(input.maxOff)) throw refuse('voucher: cap on a peso voucher', 'Only a percent voucher has a most-off amount.');
  return {
    gives: input.gives, items: [], value,
    maxOff: given(input.maxOff) ? positive(input.maxOff, 'The most off') : null,
    minBill: given(input.minBill) ? positive(input.minBill, 'The minimum bill') : null,
  };
}

const CODE_ATTEMPTS = 25;

export async function issueVoucherBatch(tx: Tx, actor: Actor, input: IssueVoucherBatchInput): Promise<{ batchId: string; issued: number }> {
  await authorize(tx, actor, 'manage_vouchers', {});
  if (input.reason !== 'promo' && input.reason !== 'complaint') throw refuse('voucher: bad reason', 'Choose why the vouchers are given: a promo or a complaint.');
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (name.length < 1 || name.length > 120) throw refuse('voucher: bad name', 'Give the vouchers a name or a note of 1 to 120 characters.');
  const count = wholeNumber(input.count, { what: 'How many codes', min: 1, max: VOUCHER_BATCH_MAX });
  if (!(input.expiresAt instanceof Date) || Number.isNaN(input.expiresAt.getTime())) throw refuse('voucher: bad expiry', 'Choose the last day the vouchers can be used.');
  if (input.expiresAt.getTime() <= (await vouchersRepo.dbNow(tx)).getTime()) throw refuse('voucher: expiry in the past', 'The last day must be in the future.');
  const what = await givesOf(tx, actor.orgId, input);
  const terms = checkTerms(input.terms);
  let storeIds: string[] | null = null;
  if (input.storeIds !== null) {
    storeIds = [...new Set((input.storeIds ?? []).map((s) => uuidInput(s, 'The store')))];
    if (storeIds.length === 0) throw refuse('voucher: no stores', 'Choose at least one store, or choose all stores.');
    if ((await vouchersRepo.countStoresOfOrg(tx, actor.orgId, storeIds)) !== storeIds.length) throw refuse('voucher: unknown store', 'One of the chosen stores does not exist.');
  }

  const batch = await vouchersRepo.insertBatch(tx, { orgId: actor.orgId, reason: input.reason, name, storeIds, expiresAt: input.expiresAt, issuedBy: actor.personId, terms, ...what });
  // Codes are crypto-random; a collision with an existing code of the organisation is skipped by the database and the shortfall drawn again.
  let have = 0;
  for (let attempt = 0; attempt < CODE_ATTEMPTS && have < count; attempt++) {
    const want = new Set<string>();
    while (want.size < count - have) want.add(newVoucherCode());
    have += (await vouchersRepo.insertCodes(tx, actor.orgId, batch.id, [...want])).length;
  }
  if (have < count) throw refuse('voucher: no free codes after retries', 'Could not make that many codes just now. Try again.');
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'voucher.issued',
    storeId: null,
    entityId: batch.id,
    before: null,
    after: { reason: input.reason, name, ...what, storeIds, expiresAt: input.expiresAt.toISOString(), count },
    source: 'web',
  });
  return { batchId: batch.id, issued: count };
}

/** Cancels one voucher that has not been used. A used or already-cancelled one is refused in words. */
export async function cancelVoucher(tx: Tx, actor: Actor, input: { voucherId: string }): Promise<void> {
  await authorize(tx, actor, 'manage_vouchers', {});
  const id = uuidInput(input.voucherId, 'The voucher');
  const v = await vouchersRepo.getVoucherForUpdate(tx, actor.orgId, id);
  if (!v) throw refuse('voucher: not found', 'That voucher does not exist.');
  if (v.status === 'used') throw refuse('voucher: used', 'This voucher was already used, so it cannot be cancelled.');
  if (v.status === 'cancelled') throw refuse('voucher: already cancelled', 'This voucher is already cancelled.');
  if (!(await vouchersRepo.cancelOne(tx, actor.orgId, id, actor.personId))) throw refuse('voucher: changed under us', 'This voucher was just used or cancelled. Reload the list.');
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'voucher.cancelled',
    storeId: null,
    entityId: id,
    before: { status: 'active' },
    after: { status: 'cancelled', batchId: v.batchId },
    source: 'web',
  });
}

/** Cancels every unused code of a batch. Used codes stay used. Returns how many were cancelled. */
export async function cancelVoucherBatch(tx: Tx, actor: Actor, input: { batchId: string }): Promise<{ cancelled: number }> {
  await authorize(tx, actor, 'manage_vouchers', {});
  const id = uuidInput(input.batchId, 'The batch');
  if (!(await vouchersRepo.getBatch(tx, actor.orgId, id))) throw refuse('voucher: batch not found', 'That batch of vouchers does not exist.');
  const cancelled = await vouchersRepo.cancelUnusedOfBatch(tx, actor.orgId, id, actor.personId);
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'voucher.cancelled',
    storeId: null,
    entityId: id,
    before: null,
    after: { batchId: id, cancelled, scope: 'batch' },
    source: 'web',
  });
  return { cancelled };
}
