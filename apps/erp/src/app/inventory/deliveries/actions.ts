'use server';

/**
 * Server actions for the deliveries screen — T-166 / DEF-135.
 *
 * Thin adapters: parse `FormData`, call the domain, redirect with a message. ⭐ The actor comes
 * from the session, never the form (T-138) — authorization is `createDeliveryDocument` /
 * `receiveDeliveryDocument`'s own first statement, not repeated here. Every mutation runs under
 * the org's RLS principal (`withOrgPrincipal`), the same way the AP, trade-orders and
 * commissary-catalogue actions do.
 *
 * ⭐ The photo is UPLOADED here, never typed — same discipline as `ap/actions.ts`'s
 * `recordInvoiceAction`. Upload and the delivery insert share ONE transaction, so a delivery can
 * never reference a file that was not actually written.
 */
import { redirectWithFlash } from '@/lib/flash';
import { inventoryNav } from '../nav';

const nav = (fd: FormData) => inventoryNav(fd, ['all', 'draft', 'received', 'void', 'waiting']);
import { revalidatePath } from 'next/cache';
import { can, verifyAdminApproval, type Actor } from '@shareat/auth';
import { addBillToDelivery, assertFieldRules, claimUpload, markExtraEntered, receiveDeliveryDocument, recordGoodsPurchase, voidDelivery, type ExpensePaymentMethod, type GoodsBillInput } from '@shareat/domain';
import { validateMoneyLines } from '@shareat/domain/money-lines';
import { apRepo, billedGoodsRepo } from '@shareat/db';
import { loadMoneyLines } from '@/lib/money-lines/load';
import { readMoneyLines } from '@/lib/money-lines/read';
import { resolveUploadedFile } from '@/lib/uploaded-file';
import { INVENTORY_DELIVERY_RULES, INVENTORY_DELIVERY_VOID_RULES } from '@shareat/domain/field-rules';
import { loadDestructiveTarget, recordApproval } from '@/lib/destructive';
import type { ShortageReason } from '@shareat/db/schema';
import { withOrgPrincipal } from './lib';
import { requireActor } from '../../../lib/session';
import { peso } from '../../../lib/format';
import { pgMessageOf } from '@shareat/db/pg-error';
import { errorMessage as sharedErrorMessage } from '@/lib/constraint-messages';
import { isPresentable } from '../../../lib/error-shape';

function str(fd: FormData, key: string): string {
  const v = fd.get(key);
  return typeof v === 'string' ? v.trim() : '';
}

/** Repeated fields — one per dynamic line row. Parallel arrays, in document order. */
function strs(fd: FormData, key: string): string[] {
  return fd.getAll(key).map((v) => (typeof v === 'string' ? v.trim() : ''));
}

const SHORTAGE_REASON_VALUES: readonly string[] = [
  'supplier_short',
  'damaged_in_transit',
  'damaged_on_arrival',
  'quality_reject',
  'count_correction',
  'other',
];

/**
 * Strips the throwing function's name — right for a log, useless on screen. Maps the handful of
 * known refusals (T-166's own DB CHECKs and trigger) onto a sentence a cashier or manager can act
 * on; anything else falls back to the raw message with its prefix trimmed.
 *
 * T-343 S5.1d — DEF-450. Every `AuthorizationError` `authorize` throws already carries the S2/S2b
 * `userMessage`; presentable wins first. The old three branches — the two capability-name checks
 * (`receive_delivery`, `allow_over_receipt`) plus the store-scope-refusal shape — answered a
 * generic sentence for every refusal on either capability regardless of the real reason — deleted,
 * not bypassed.
 *
 * T-343 S5.3b — the proof-file branch that used to live here moved into the domain itself
 * (`deliveries/documents.ts`'s own `refuse(…)`, the better of the two wordings), and is deleted
 * from here as dead code: presentable answers first, before this local regex ever runs.
 */
function errorMessage(err: unknown): string {
  if (isPresentable(err)) return sharedErrorMessage(err);
  const raw = pgMessageOf(err);

  if (/must name its supplier/.test(raw)) {
    return 'A supplier delivery must name its supplier.';
  }
  if (/deliveries_supplier_required_check/.test(raw)) {
    return 'A supplier delivery must name its supplier.';
  }
  if (/deliveries_proof_required_check/.test(raw)) {
    return 'A photo of the paper is required before this can be saved.';
  }
  if (/at least one line/.test(raw)) {
    return 'Add at least one line before saving.';
  }
  if (/conversion factor must be greater than zero/.test(raw)) {
    return "Every line's conversion factor must be greater than zero.";
  }
  if (/ordered quantity must be greater than zero/.test(raw)) {
    return "Every line's quantity must be greater than zero.";
  }
  if (/must carry a received quantity/.test(raw)) {
    return 'Every line needs a received quantity, even if it is zero.';
  }
  if (/must carry a shortage reason/.test(raw)) {
    return 'A line received short needs a reason before it can be received.';
  }
  if (/without an over-receipt approval/.test(raw)) {
    return 'A line received over what was ordered needs "allow over-receipt" ticked and a manager to receive it.';
  }
  if (/deliveries_supplier_reference_key/.test(raw)) {
    return 'This supplier and reference number are already recorded on another delivery — check you are not entering the same paper twice.';
  }
  if (/,\s*not draft/.test(raw)) {
    return 'This delivery has already been received (or voided) and cannot be received again.';
  }
  if (/was not answered/.test(raw)) {
    return 'Every line needs a received quantity before this delivery can be received.';
  }
  if (/no location and the store has no Receiving/.test(raw)) {
    return 'This store has no active room to park an undecided line in — add one under Inventory › Locations first.';
  }
  // ⚠️ Frozen-room and closed-period refusals were listed here purely to strip their prefix.
  // The shared fallback does precisely that, so both fall through to it now — same sentence,
  // one implementation (T-255).
  return sharedErrorMessage(err);
}

/**
 * The payment and bill fields of a goods form (`BillFields`). Read only for someone who may receive at the store (T-364:
 * nothing is judged or looked up before the right is known); the domain refuses anyone else.
 */
async function readBill(actor: Actor, fd: FormData, storeId: string, supplierId: string | null): Promise<GoodsBillInput | null> {
  const mode = str(fd, 'payment');
  if (mode === 'none') return null;
  if (mode !== 'now' && mode !== 'later') throw new Error('Choose how this is paid.');
  let payments: GoodsBillInput['payments'] = 'pay_later';
  if (mode === 'now') {
    const lines = readMoneyLines(fd);
    const loaded = await loadMoneyLines(actor.orgId, storeId, actor);
    const supplier = supplierId ? await withOrgPrincipal(actor.orgId, (tx) => apRepo.getSupplierById(tx, actor.orgId, supplierId)) : undefined;
    const issues = validateMoneyLines({
      direction: 'out',
      lines,
      sources: [...loaded.sources, ...loaded.otherStoreSources],
      supplierId,
      supplierName: supplier?.name ?? null,
      supplierCreditTermsDays: supplier?.creditTermsDays ?? null,
    });
    if (issues.length > 0) throw new Error(issues[0]!.message);
    payments = lines.map((l) => ({
      method: l.method as ExpensePaymentMethod,
      amount: l.amount,
      staffId: l.staffId || undefined,
      cashRequestId: l.cashRequestId || undefined,
      moneyAccountId: l.moneyAccountId || undefined,
    }));
  }
  const official = str(fd, 'isOfficialReceipt');
  return {
    invoiceNo: str(fd, 'invoiceNo') || null,
    invoiceDate: str(fd, 'invoiceDate'),
    dueDate: str(fd, 'dueDate') || null,
    ...(official === 'yes' ? { isOfficialReceipt: true } : official === 'no' ? { isOfficialReceipt: false } : {}),
    vatType: (str(fd, 'vatType') || null) as GoodsBillInput['vatType'],
    vatAmount: str(fd, 'vatAmount') || null,
    deliveryFee: str(fd, 'deliveryFee') || null,
    otherFees: str(fd, 'otherFees') || null,
    feesCategoryId: str(fd, 'feesCategoryId') || null,
    uncategorisedCategoryId: str(fd, 'uncategorisedCategoryId') || null,
    payments,
  };
}

const WAITS = "The bill waits for a manager's check.";

/** T-785: one save. The goods go into Receiving with their bill and payment, or nothing is saved. */
export async function createDeliveryAction(fd: FormData): Promise<void> {
  const actor = await requireActor('/inventory/deliveries');
  const storeId = str(fd, 'storeId');
  const kind = str(fd, 'kind') === 'supplier' ? ('supplier' as const) : ('purchase' as const);
  const supplierId = str(fd, 'supplierId') || null;
  const referenceNo = str(fd, 'referenceNo') || null;
  const deliveredOn = str(fd, 'deliveredOn');
  const fromExpense = str(fd, 'from') === 'expense';

  const itemIds = strs(fd, 'itemId');
  const orderedQuantities = strs(fd, 'orderedQuantity');
  const purchaseUnits = strs(fd, 'purchaseUnit');
  const conversionFactors = strs(fd, 'conversionFactor');
  const unitCosts = strs(fd, 'unitCost');
  // T-784: a completely empty row is ignored; a quantity or cost with no item is refused below, never dropped.
  // T-343 S5.3b R3 — numbered BEFORE the filter drops empty rows, so `lineNo` is the operator's own
  // VISIBLE form row position, not the array index of whatever survives filtering.
  const lines = Array.from({ length: Math.max(itemIds.length, orderedQuantities.length, unitCosts.length) }, (_, i) => ({
    itemId: itemIds[i] ?? '',
    orderedQuantity: orderedQuantities[i] ?? '',
    purchaseUnit: purchaseUnits[i] || 'pcs',
    conversionFactor: conversionFactors[i] || '1',
    // T-328 — never `?? '0'`: a request with a shorter `unitCost` array than `itemId` must be refused, not saved as a free line.
    unitCost: unitCosts[i] ?? '',
    locationId: null,
    lineNo: i + 1,
  })).filter((l) => l.itemId || l.orderedQuantity || l.unitCost);
  const unnamed = lines.find((l) => !l.itemId);

  let deliveryId = '';
  let billed = false;
  let warning = '';
  try {
    // T-440 S9 (iii): the field check runs only for a caller the domain's first authorize() would let in
    // ('receive_delivery' at this store); anyone else is refused by that gate, and logged once, before any field sentence.
    let allowed = false;
    await withOrgPrincipal(actor.orgId, async (tx) => {
      if (await can(tx, actor, 'receive_delivery', { storeId })) {
        allowed = true;
        assertFieldRules(INVENTORY_DELIVERY_RULES, fd);
        if (unnamed) throw new Error(`Line ${unnamed.lineNo}: choose an item from the list.`);
      }
    });
    const bill = allowed ? await readBill(actor, fd, storeId, supplierId) : null;
    const result = await withOrgPrincipal(actor.orgId, async (tx) => {
      const proofFileId = await resolveUploadedFile(tx, actor, fd, 'proofPhoto', { purpose: 'receipt_photo', storeId });
      if (!proofFileId) {
        throw new Error('A photo of the paper is required — a link or a typed reference is not evidence.');
      }
      const saved = await recordGoodsPurchase(tx, actor, {
        requestId: str(fd, 'requestId'),
        storeId,
        kind,
        supplierId,
        referenceNo,
        deliveredOn,
        proofFileId,
        lines,
        bill,
      });
      if (!saved.replay) await claimUpload(tx, actor, { fileId: proofFileId, purpose: 'receipt_photo', storeId, linkTo: saved.deliveryId });
      const countId = str(fd, 'putawayCountId');
      if (countId && !saved.replay) await markExtraEntered(tx, actor, { countId });
      return saved;
    });
    deliveryId = result.deliveryId;
    billed = !!result.invoiceId;
    warning = [...result.warnings.map((w) => w.message), result.duplicateBillWarning ?? ''].filter(Boolean).join(' ');
  } catch (err) {
    if (fromExpense) return await redirectWithFlash('/expenses/new', { store: storeId, tab: 'goods' }, { error: errorMessage(err) });
    return await redirectWithFlash('/inventory/deliveries', nav(fd), { error: errorMessage(err) });
  }

  revalidatePath('/inventory/deliveries');
  revalidatePath('/expenses');
  return await redirectWithFlash(`/inventory/deliveries/${deliveryId}`, {}, {
    stamp: 'RECEIVED',
    ok: `Saved. The goods are in Receiving. ${billed ? WAITS : 'Add the bill here when it arrives.'}`,
    ...(warning ? { warning } : {}),
  });
}

/** "Add bill" on a delivery recorded with no bill yet. */
export async function addBillAction(fd: FormData): Promise<void> {
  const actor = await requireActor('/inventory/deliveries');
  const deliveryId = str(fd, 'deliveryId');
  const page = `/inventory/deliveries/${deliveryId}`;
  let warning = '';
  try {
    const prices = Object.fromEntries(strs(fd, 'priceItemId').map((itemId, i) => [itemId, strs(fd, 'price')[i] ?? '']));
    const supplierId = str(fd, 'supplierId') || null;
    const found = await withOrgPrincipal(actor.orgId, async (tx) => {
      const delivery = await billedGoodsRepo.getBillDelivery(tx, actor.orgId, deliveryId);
      return delivery && (await can(tx, actor, 'receive_delivery', { storeId: delivery.store_id })) ? delivery : null;
    });
    const bill = found ? await readBill(actor, fd, found.store_id, found.supplier_id ?? supplierId) : null;
    const result = await withOrgPrincipal(actor.orgId, (tx) =>
      // A delivery this person may not receive has no bill read; the domain's own check refuses it.
      addBillToDelivery(tx, actor, { deliveryId, prices, supplierId, bill: bill ?? { invoiceNo: null, invoiceDate: '', payments: 'pay_later' } }),
    );
    warning = result.duplicateWarning ?? '';
  } catch (err) {
    return await redirectWithFlash(page, {}, { error: errorMessage(err) });
  }
  revalidatePath(page);
  revalidatePath('/expenses');
  return await redirectWithFlash(page, {}, { ok: `Bill added. ${WAITS}`, ...(warning ? { warning } : {}) });
}

export async function voidDeliveryAction(fd: FormData): Promise<void> {
  const actor = await requireActor('/inventory/deliveries');
  const deliveryId = str(fd, 'deliveryId');
  const page = `/inventory/deliveries/${deliveryId}`;
  try {
    // T-412 Tier P: an administrator's PIN, verified on the server against the RECORD's store.
    const target = await loadDestructiveTarget(actor, 'delivery', deliveryId, ['void_supplier_invoice']);
    assertFieldRules(INVENTORY_DELIVERY_VOID_RULES, fd);
    const approval = await verifyAdminApproval(null, { actor, storeId: target.storeId, pin: str(fd, 'adminPin'), capability: 'void_supplier_invoice' });
    await withOrgPrincipal(actor.orgId, async (tx) => {
      await voidDelivery(tx, actor, { deliveryId, reason: str(fd, 'reason') });
      await recordApproval(tx, actor, approval, { capability: 'void_supplier_invoice', entityType: 'delivery', entityId: deliveryId, storeId: target.storeId });
    });
  } catch (err) {
    return await redirectWithFlash(page, {}, { error: errorMessage(err) });
  }
  revalidatePath(page);
  revalidatePath('/inventory/deliveries');
  return await redirectWithFlash(page, {}, { stamp: 'VOID', ok: 'Delivery voided. Its stock and entry are undone.' });
}

export async function receiveDeliveryAction(fd: FormData): Promise<void> {
  const actor = await requireActor('/inventory/deliveries');
  const deliveryId = str(fd, 'deliveryId');

  // ⭐ ONE checkbox for the whole document — matching the screen's single "allow over-receipt"
  // control. It only matters for a line actually received above what was ordered; the trigger
  // (and `receiveDeliveryDocument`'s own `authorize` call) refuse it everywhere else it is ignored.
  const overReceiptOk = fd.get('overReceiptOk') === 'on';

  const lineIds = strs(fd, 'lineId');
  const receivedQuantities = strs(fd, 'receivedQuantity');
  const shortageReasons = strs(fd, 'shortageReason');
  const locationOverrides = strs(fd, 'locationId');

  const lines = lineIds.map((lineId, i) => ({
    lineId,
    receivedQuantity: receivedQuantities[i] || '0',
    shortageReason: SHORTAGE_REASON_VALUES.includes(shortageReasons[i] ?? '')
      ? (shortageReasons[i] as ShortageReason)
      : null,
    overReceiptOk,
    // Empty = "keep whatever room the draft named" (possibly still undecided, i.e. Receiving);
    // never coerced to `null`, which would force a re-park even for an already-chosen room.
    locationId: locationOverrides[i] || undefined,
  }));

  let message = '';
  try {
    const result = await withOrgPrincipal(actor.orgId, (tx) =>
      receiveDeliveryDocument(tx, actor, { deliveryId, lines }),
    );
    message = `Received. Posted at ${peso(result.totalValue)} — journal ${result.entryId}.`;
  } catch (err) {
    return await redirectWithFlash(`/inventory/deliveries/${deliveryId}`, {}, { error: errorMessage(err) });
  }

  revalidatePath('/inventory/deliveries');
  revalidatePath(`/inventory/deliveries/${deliveryId}`);
  return await redirectWithFlash(`/inventory/deliveries/${deliveryId}`, {}, { stamp: 'RECEIVED', ok: message });
}
