'use server';

/**
 * Server actions for the customer and price-list screens. T-129.
 *
 * ⛔ The gates live in the services, not here. A gate in a server action protects one caller.
 */
import { arRepo, customersRepo, itemsRepo } from '@shareat/db';
import { parseDecimalInput, parseMoneyInput } from '@shareat/domain/money-input';
import { logger } from '@shareat/core/logger';
import { compare, money, ZERO } from '@shareat/core/money';
import { packOf, pricesOfRule } from '@shareat/domain/pack';
import { CHARGE_VOID_RULES, CHARGE_WRITE_OFF_RULES, COLLECTION_RECORD_RULES, COLLECTION_VOID_RULES, CUSTOMER_ADD_RULES, PRICE_SETUP_RULES } from '@shareat/domain/field-rules';
import {
  assertFieldRules,
  createCustomer,
  createPriceList,
  renamePriceList,
  setPriceListDefaultRule,
  reactivateCustomer,
  reconcileCustomer,
  recordCollection,
  retireCustomer,
  setCustomerPriceList,
  setDefaultPriceList,
  setPrice,
  claimUpload,
  voidCharge,
  voidCollection,
  writeOffCharge,
  suggestCollectionAllocation,
} from '@shareat/domain';
import type { CustomerGroup, PricingMode } from '@shareat/db/schema';
import { withOrgPrincipal } from './lib';
import { requireActor } from '../../lib/session';
import { redirectWithFlash } from '@/lib/flash';
import { keepTyping } from '@/lib/keep-typing';
import { CUSTOMER_PRICE_LIST, PRICE_SETUP_EDIT } from './typed-forms';
import { errorMessage } from '@/lib/constraint-messages';
import { can, verifyAdminApproval } from '@shareat/auth';
import { loadDestructiveTarget, recordApproval } from '@/lib/destructive';
import { resolveUploadedFile } from '@/lib/uploaded-file';

function str(fd: FormData, key: string): string {
  const v = fd.get(key);
  return typeof v === 'string' ? v.trim() : '';
}

/**
 * T-398 S5c. Days to pay, as the supplier form offers it: an explicit choice, never a bare number box. Raw here, judged in the domain after
 * `authorize`. Cash on delivery and an absent selector are NULL; an unrecognised mode is refused, never read as a day count.
 */
function creditTermsFrom(fd: FormData): string | null | undefined {
  if (!fd.has('termsMode')) return undefined;
  const mode = str(fd, 'termsMode');
  if (mode === 'cod') return null;
  if (mode === 'credit') return str(fd, 'creditTermsDays');
  return 'unrecognised';
}

export async function createCustomerAction(formData: FormData): Promise<void> {
  const actor = await requireActor();
  let message = '';
  try {
    // ⭐ ONE picker on the form, split here. Offering two independent dropdowns would let someone
    // fill both, and the whole point is that a customer has at most one counterparty.
    const link = str(formData, 'counterparty');
    const [kind, id] = link ? link.split(':') : ['', ''];

    const result = await withOrgPrincipal(actor.orgId, async (tx) => {
      // Judged only once the actor holds the gate: capability copied from createCustomer's first authorize() (S9 pattern iii;
      // the domain function also serves the master-data script, so the rule stays in the action).
      if ((await can(tx, actor, 'manage_chart_of_accounts', {})) || (await can(tx, actor, 'create_customer', {}))) assertFieldRules(CUSTOMER_ADD_RULES, formData);
      return createCustomer(tx, actor, {
        name: str(formData, 'name'),
        address: str(formData, 'address') || null,
        contactNo: str(formData, 'contactNo') || null,
        counterpartyStoreId: kind === 'store' ? id! : null,
        counterpartyOrgId: kind === 'org' ? id! : null,
        priceListId: str(formData, 'priceListId') || null,
        customerGroup: (str(formData, 'customerGroup') || undefined) as CustomerGroup | undefined, // absent = the domain's default; the cashier's form does not render it
        notes: str(formData, 'notes') || null,
        creditTermsDays: creditTermsFrom(formData),
      });
    });
    // ⚠️ Says what the treatment MEANS, because "internal" alone does not tell anyone that the
    // movement will not be revenue.
    message =
      result.treatment === 'internal'
        ? 'Recorded as one of our own stores — movements to it eliminate and are never revenue.'
        : result.treatment === 'inter_entity'
          ? 'Recorded as another company — movements to it are real revenue and a real receivable.'
          : 'Recorded as an external customer — real revenue.';
  } catch (err) {
    return await redirectWithFlash('/customers', {}, { error: errorMessage(err) });
  }
  return await redirectWithFlash('/customers', {}, { ok: message });
}

export async function reconcileCustomerAction(formData: FormData): Promise<void> {
  const actor = await requireActor();
  let message = '';
  try {
    const asOf = str(formData, 'asOf');
    await withOrgPrincipal(actor.orgId, (tx) =>
      reconcileCustomer(tx, actor, { customerId: str(formData, 'customerId'), asOf }),
    );
    message = `Anchored at ${asOf}. Everything before it is treated as settled.`;
  } catch (err) {
    return await redirectWithFlash('/customers', {}, { error: errorMessage(err) });
  }
  return await redirectWithFlash('/customers', {}, { ok: message });
}

// -------------------------------------------------------------------------------------
// The four that CLEAR a receivable — T-226 / DEF-190
//
// ⛔ Until these existed, `1210` was raised automatically by trade dispatch and cleared by
// nothing any human could reach. `recordCollection`, `voidCollection` and `writeOffCharge`
// shipped with T-131 on 2 September, fully gated and fully tested, with zero callers under
// `apps/` — so a customer's debt could be created and never settled, and a customer who hit
// their credit limit could never be dispatched to again.
//
// ⛔ Every gate is `authorize()` INSIDE the service. Nothing is re-checked here: a gate in a
// server action protects one caller.
// -------------------------------------------------------------------------------------

export interface AutoAllocateCollectionRequest {
  customerId: string;
  storeId: string;
  amount: string;
  /** Boxes the operator has already typed into, by hand — never re-filled (Ian's ruling 2). */
  typed: { chargeId: string; amount: string }[];
}

export type AutoAllocateCollectionResponse =
  | { ok: true; allocations: { chargeId: string; amountApplied: string }[]; surplus: string }
  | { ok: false; error: string };

/**
 * T-330 — "Auto-allocate (oldest first)" for a customer collection. Mirrors AP's
 * `autoAllocatePaymentAction` exactly: called imperatively from the form, computes nothing
 * itself — `suggestCollectionAllocation` is read-only (invariant 5) — and never posts; the
 * operator still presses "Record collection" (§2). ⭐ AR's `openItems` already carries `dueDate`
 * and `referenceNo` (AMENDMENT 4 — no separate ordering-key lookup exists or is needed on this
 * side), so `keys` is built directly from `open`, never re-queried.
 */
export async function autoAllocateCollectionAction(
  req: AutoAllocateCollectionRequest,
): Promise<AutoAllocateCollectionResponse> {
  const actor = await requireActor();
  try {
    const result = await withOrgPrincipal(actor.orgId, async (tx) => {
      const open = await arRepo.openItems(tx, actor.orgId, req.customerId, req.storeId);
      const keys = open.map((o) => ({
        chargeId: o.chargeId,
        dueDate: o.dueDate,
        chargeDate: o.chargeDate,
        referenceNo: o.referenceNo,
      }));
      return suggestCollectionAllocation(
        tx,
        actor,
        req.storeId,
        req.amount,
        open,
        keys,
        req.typed.map((t) => {
          // T-343 S5.5n / DEF-459 — logged before rethrowing: a malformed allocation amount is a
          // real-world typo worth seeing in the logs, not only on the screen the throw already
          // reaches.
          let amount: ReturnType<typeof parseMoneyInput>;
          try {
            amount = parseMoneyInput(t.amount, `suggestCollectionAllocation: the amount typed for charge ${t.chargeId}`, 'An amount you typed against a charge');
          } catch (err) {
            logger.info({ err }, 'suggestCollectionAllocation: malformed allocation amount');
            throw err;
          }
          return { id: t.chargeId, amount };
        }),
      );
    });
    return { ok: true, allocations: result.allocations, surplus: result.surplus };
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
}

export async function recordCollectionAction(formData: FormData): Promise<void> {
  const actor = await requireActor();
  const customerId = str(formData, 'customerId');
  const storeId = str(formData, 'storeId');
  let message = '';
  try {
    if (!storeId) throw new Error('Choose a store — a collection settles one store’s charges.');

    // ⛔ One row per ticked charge. The domain refuses an empty `allocations[]` citing bible
    // §16.10 (*a collection must never float unallocated*) — v1 let money arrive tied to nothing
    // on 38 collections and there was then no way to re-apply it.
    const chargeIds = formData.getAll('allocateChargeId').map(String);
    // T-328/7th-shape — was `.filter((a) => a.amountApplied && Number(a.amountApplied) > 0)`.
    // `Number('abc') > 0` is false, so a mistyped allocation was silently dropped with no message
    // at all. Blank stays skipped (an unticked charge); anything else is left for `recordCollection`
    // to accept or refuse with a readable sentence.
    const allocations = chargeIds
      .map((chargeId) => ({ chargeId, amountApplied: str(formData, `allocateAmount_${chargeId}`) }))
      .filter((a) => a.amountApplied);

    const creditApplied = str(formData, 'creditApplied');

    // ⭐ The proof is UPLOADED, never typed — the same `uploadFile` path `/ap` uses (T-141), which
    // strips EXIF, derives the storage path from the session, and writes a `stored_files` row.
    // ⚠️ Upload and post share ONE transaction, so a collection can never reference a file that
    // was not written; a failed post leaves orphan bytes for T-141's sweep, the cheaper failure.
    const result = await withOrgPrincipal(actor.orgId, async (tx) => {
      // Judged only once the actor holds the gate: capability copied from recordCollection's first authorize() (S9 pattern iii;
      // the domain function is also called by trade returns).
      if (await can(tx, actor, 'record_ar_collection', { storeId })) assertFieldRules(COLLECTION_RECORD_RULES, formData);
      const receiptFileId = await resolveUploadedFile(tx, actor, formData, 'receiptPhoto', { purpose: 'receipt_photo', storeId });
      const saved = await recordCollection(tx, actor, {
        storeId,
        customerId,
        collectionDate: str(formData, 'collectionDate'),
        // ⚠️ GROSS — what the receivable is relieved by. The bank receives this minus the fee.
        amount: str(formData, 'amount'),
        // ⛔ The fee is booked HERE and nowhere else. v1 recognised it twice, in the collection
        // and again as an expense document: ₱198,148.29 across two stores, 37 documents voided.
        // T-371 R6 — `ar_collections.platform_fee` has a default: a blank fee is omitted, never a typed '0'.
        ...(str(formData, 'platformFee') ? { platformFee: str(formData, 'platformFee') } : {}),
        moneyAccountId: str(formData, 'moneyAccountId'),
        referenceNo: str(formData, 'referenceNo') || null,
        notes: str(formData, 'notes') || null,
        receiptFileId,
        // T-343 S5.5n / DEF-457 — was `creditApplied && Number(creditApplied) > 0`. `Number('1,000')`
        // is `NaN`, so a comma-typed credit was silently DROPPED rather than reaching
        // `recordCollection`'s own `parseMoneyInput`, and the collection posted as if no credit had
        // been applied at all. Blank stays omitted (the domain defaults to '0'); anything else,
        // '0' included, is left for `recordCollection` to accept or refuse with a readable sentence
        // — same fix shape as `allocations` above.
        ...(creditApplied ? { creditApplied } : {}),
        allocations,
      });
      if (receiptFileId) await claimUpload(tx, actor, { fileId: receiptFileId, purpose: 'receipt_photo', storeId, linkTo: saved.collectionId });
      return saved;
    });
    // ⚠️ Says where a surplus WENT. v1 showed a floating `unallocatedAmount` and no way to spend
    // it; here it is a real `2140` balance the next collection can draw on.
    message =
      `Collected. ₱${result.allocated} settled against named charges` +
      (compare(money(result.surplus), ZERO) > 0
        ? `, and ₱${result.surplus} more than was owed is now store credit they can spend next time.`
        : '.');
  } catch (err) {
    return await redirectWithFlash(`/customers/${customerId}`, { store: storeId }, { error: errorMessage(err) });
  }
  return await redirectWithFlash(`/customers/${customerId}`, { store: storeId }, { ok: message });
}

export async function voidCollectionAction(formData: FormData): Promise<void> {
  const actor = await requireActor();
  const customerId = str(formData, 'customerId');
  const storeId = str(formData, 'storeId');
  try {
    const reason = str(formData, 'reason');
    // T-412 Tier P (DEF-654): an administrator's PIN, verified on the server against the RECORD's store.
    const collectionId = str(formData, 'collectionId');
    const target = await loadDestructiveTarget(actor, 'ar_collection', collectionId, ['record_ar_collection']);
    assertFieldRules(COLLECTION_VOID_RULES, formData);
    const approval = await verifyAdminApproval(null, { actor, storeId: target.storeId!, pin: str(formData, 'adminPin'), capability: 'record_ar_collection' });
    await withOrgPrincipal(actor.orgId, async (tx) => {
      await voidCollection(tx, actor, { collectionId, reason });
      await recordApproval(tx, actor, approval, { capability: 'record_ar_collection', entityType: 'ar_collection', entityId: collectionId, storeId: target.storeId });
    });
  } catch (err) {
    return await redirectWithFlash(`/customers/${customerId}`, { store: storeId }, { error: errorMessage(err) });
  }
  // ⚠️ "Reversed, not deleted" is the whole point: the allocations stay, so the charges it
  // settled correctly reopen and the aging picks them up again.
  return await redirectWithFlash(`/customers/${customerId}`, { store: storeId }, {
    stamp: 'VOID',
    ok: 'Collection voided — reversed, not deleted, and the charges it settled are open again.',
  });
}

export async function voidChargeAction(formData: FormData): Promise<void> {
  const actor = await requireActor();
  const customerId = str(formData, 'customerId');
  const storeId = str(formData, 'storeId');
  try {
    const reason = str(formData, 'reason');
    // T-412 Tier P: an administrator's PIN, verified on the server against the RECORD's store.
    const chargeId = str(formData, 'chargeId');
    const target = await loadDestructiveTarget(actor, 'ar_charge', chargeId, ['approve_buyer']);
    assertFieldRules(CHARGE_VOID_RULES, formData);
    const approval = await verifyAdminApproval(null, { actor, storeId: target.storeId, pin: str(formData, 'adminPin'), capability: 'approve_buyer' });
    await withOrgPrincipal(actor.orgId, async (tx) => {
      await voidCharge(tx, actor, { chargeId, reason });
      await recordApproval(tx, actor, approval, { capability: 'approve_buyer', entityType: 'ar_charge', entityId: chargeId, storeId: target.storeId });
    });
  } catch (err) {
    return await redirectWithFlash(`/customers/${customerId}`, { store: storeId }, { error: errorMessage(err) });
  }
  return await redirectWithFlash(`/customers/${customerId}`, { store: storeId }, { stamp: 'VOID', ok: 'Charge voided — the entry is reversed, and it stays listed.' });
}

export async function writeOffChargeAction(formData: FormData): Promise<void> {
  const actor = await requireActor();
  const customerId = str(formData, 'customerId');
  const storeId = str(formData, 'storeId');
  let message = '';
  try {
    const amount = str(formData, 'amount');
    const reason = str(formData, 'reason');
    // T-412 Tier P: an administrator's PIN, verified on the server against the RECORD's store (not the `storeId` field above,
    // which only carries the page's navigation).
    const chargeId = str(formData, 'chargeId');
    const target = await loadDestructiveTarget(actor, 'ar_charge', chargeId, ['write_off_receivable']);
    assertFieldRules(CHARGE_WRITE_OFF_RULES, formData);
    const approval = await verifyAdminApproval(null, { actor, storeId: target.storeId, pin: str(formData, 'adminPin'), capability: 'write_off_receivable' });
    const result = await withOrgPrincipal(actor.orgId, async (tx) => {
      const written = await writeOffCharge(tx, actor, { chargeId, amount, reason });
      // A resubmit that resolves to the earlier write-off changed nothing, so it is not approved a second time.
      if (!written.alreadyRecorded) {
        await recordApproval(tx, actor, approval, { capability: 'write_off_receivable', entityType: 'ar_charge', entityId: chargeId, storeId: target.storeId });
      }
      return written;
    });
    // ⭐ T-367 / DEF-201 — a double-click (or a resubmit) resolves harmlessly; say so rather than
    // implying a second write-off just posted.
    message = result.alreadyRecorded
      ? 'This write-off was already recorded — nothing new was posted.'
      : `₱${amount} written off to bad debt. Entry ${result.entryId.slice(0, 8)}.`;
  } catch (err) {
    // ⛔ The domain refuses the charge's own author, and that refusal is SURFACED rather than
    // pre-empted. Hiding the button for that person would teach that write-off is unavailable,
    // when the truth is that it needs a second pair of eyes.
    return await redirectWithFlash(`/customers/${customerId}`, { store: storeId }, { error: errorMessage(err) });
  }
  return await redirectWithFlash(`/customers/${customerId}`, { store: storeId }, { ok: message });
}

export async function createPriceListAction(formData: FormData): Promise<void> {
  const actor = await requireActor();
  let id = '';
  try {
    const created = await withOrgPrincipal(actor.orgId, (tx) =>
      createPriceList(tx, actor, {
        name: str(formData, 'name'),
        description: str(formData, 'description') || null,
        // T-701 S3: a NEW setup is a name + a rule, so it can never leave an item unpriced. The rule is required here.
        defaultRule: { mode: str(formData, 'defaultMode'), figure: str(formData, 'defaultRate') },
      }),
    );
    id = created.id;
  } catch (err) {
    return await redirectWithFlash('/prices', { tab: 'setups' }, { error: errorMessage(err) });
  }
  return await redirectWithFlash('/prices', { tab: 'setups', setup: id }, { ok: 'Setup created. Add exceptions to it below.' });
}

/**
 * T-701 S3. The Price setups tab's ONE Edit per setup: its name and its rule together. The name goes through `renamePriceList` (only when it changed), the rule
 * through `setPriceListDefaultRule`; each authorizes first and owns its own refusals and audit row.
 */
export async function updatePriceSetupAction(formData: FormData): Promise<void> {
  const actor = await requireActor();
  const priceListId = str(formData, 'priceListId');
  try {
    await withOrgPrincipal(actor.orgId, async (tx) => {
      // T-440 S9: the field check runs only for a caller the rule setter's own gate would let in (a refused person is told "you may not", never "your figure is wrong").
      if (await can(tx, actor, 'manage_price_lists', {})) assertFieldRules(PRICE_SETUP_RULES, formData);
      const current = await customersRepo.getPriceList(tx, actor.orgId, priceListId);
      const name = str(formData, 'name');
      if (current && name.trim() !== current.name) await renamePriceList(tx, actor, { priceListId, name });
      await setPriceListDefaultRule(tx, actor, { priceListId, rule: { mode: str(formData, 'defaultMode'), figure: str(formData, 'defaultRate') } });
    });
  } catch (err) {
    return await redirectWithFlash('/prices', { tab: 'setups', setup: priceListId }, { error: errorMessage(err), typed: keepTyping(formData, PRICE_SETUP_EDIT, priceListId, { actorId: actor.personId }) });
  }
  return await redirectWithFlash('/prices', { tab: 'setups', setup: priceListId }, { ok: 'Setup saved.' });
}

export async function setPriceAction(formData: FormData): Promise<void> {
  const actor = await requireActor();
  const priceListId = str(formData, 'priceListId');
  try {
    await withOrgPrincipal(actor.orgId, (tx) =>
      setPrice(tx, actor, {
        priceListId,
        // ⭐ T-145: the form picks a real item now. The old free-text code is what allowed the
        // same product to exist under three spellings on three lists.
        itemId: str(formData, 'itemId'),
        // T-649: the price is a fixed rate, the delivery cost + an amount, or the delivery cost + a percent. A form that sends no mode is a fixed price.
        // The domain reads only the figure the chosen mode uses, so a stale box from another mode never reaches the row.
        mode: (str(formData, 'pricingMode') || 'fixed') as PricingMode,
        rate: str(formData, 'rate'),
        markupAmount: str(formData, 'markupAmount'),
        markupPercent: str(formData, 'markupPercent'),
        unit: str(formData, 'unit') || null,
      }),
    );
  } catch (err) {
    return await redirectWithFlash('/prices', { tab: 'setups', setup: priceListId }, { error: errorMessage(err) });
  }
  return await redirectWithFlash('/prices', { tab: 'setups', setup: priceListId }, {
    // ⚠️ Says "replaced", because re-quoting an item does not add a second row.
    ok: 'Rate saved. Re-quoting an item replaces its rate — a list holds one price per item.',
  });
}

/**
 * T-649. Make a price list the default (a customer with no list of their own is priced from it), or stop one being the default (`priceListId` blank).
 * `setDefaultPriceList` authorizes and owns every rule and the audit row; safe to repeat.
 */
export async function setDefaultPriceListAction(formData: FormData): Promise<void> {
  const actor = await requireActor();
  const priceListId = str(formData, 'priceListId');
  try {
    await withOrgPrincipal(actor.orgId, (tx) => setDefaultPriceList(tx, actor, { priceListId: priceListId || null }));
  } catch (err) {
    return await redirectWithFlash('/prices', { tab: 'setups' }, { error: errorMessage(err) });
  }
  return await redirectWithFlash('/prices', { tab: 'setups' }, {
    ok: priceListId
      ? 'Default list set. Customers with no list of their own are now priced from it.'
      : 'No default list now. A customer with no list of their own has rates typed on each order.',
  });
}

/**
 * T-713. The customer profile's one Edit for the price list that prices this customer; blank = "use the default list".
 * `setCustomerPriceList` authorizes and owns the rules (same org, not retired) and the audit row.
 */
export async function setCustomerPriceListAction(formData: FormData): Promise<void> {
  const actor = await requireActor();
  const customerId = str(formData, 'customerId');
  try {
    await withOrgPrincipal(actor.orgId, (tx) => setCustomerPriceList(tx, actor, { customerId, priceListId: str(formData, 'priceListId') || null }));
  } catch (err) {
    return await redirectWithFlash(`/customers/${customerId}`, {}, { error: errorMessage(err), typed: keepTyping(formData, CUSTOMER_PRICE_LIST, customerId, { actorId: actor.personId }) });
  }
  return await redirectWithFlash(`/customers/${customerId}`, {}, { ok: 'Price list saved. New trade orders for this customer use it for their default rates.' });
}

/** T-715. Retire a customer, or bring one back (`reactivate=1`). `retireCustomer` / `reactivateCustomer` authorize and write the audit row. */
export async function setCustomerRetiredAction(formData: FormData): Promise<void> {
  const actor = await requireActor();
  const customerId = str(formData, 'customerId');
  const bringBack = str(formData, 'reactivate') === '1';
  try {
    await withOrgPrincipal(actor.orgId, (tx) => (bringBack ? reactivateCustomer(tx, actor, { customerId }) : retireCustomer(tx, actor, { customerId })));
  } catch (err) {
    return await redirectWithFlash(`/customers/${customerId}`, {}, { error: errorMessage(err) });
  }
  return await redirectWithFlash(
    `/customers/${customerId}`,
    {},
    { ok: bringBack ? 'Customer reactivated. New orders can be started for them again.' : 'Customer retired. No new orders can be started for them; collecting what they owe still works.' },
  );
}

/**
 * T-649. The live line under "Set a rate": the item's delivery cost today and what the markup typed so far would charge. Judged by `pricesOfRule` itself (T-795),
 * with the cost read here, never taken from the browser. Null: not allowed or not a markup way. `price` null: a figure not typed yet (or not a number).
 */
export async function previewListRateAction(input: {
  itemId: string;
  pricingMode: string;
  markupAmount?: string;
  markupPercent?: string;
  unit?: string;
}): Promise<{ cost: string | null; price: string | null; packPrice?: string | null } | null> {
  const actor = await requireActor();
  const mode = input.pricingMode;
  if (mode !== 'fixed_markup' && mode !== 'percent_markup') return null;
  return withOrgPrincipal(actor.orgId, async (tx) => {
    if (!(await can(tx, actor, 'manage_chart_of_accounts', {}))) return null;
    const cost = (await itemsRepo.costBasisFor(tx, actor.orgId, String(input.itemId ?? '')))?.basis ?? null;
    if (cost === null) return { cost: null, price: null };
    const typed = (mode === 'fixed_markup' ? input.markupAmount : input.markupPercent) ?? '';
    if (typed.trim() === '') return { cost, price: null };
    try {
      // The figure is parsed exactly as `setPrice` parses it (same shapes, same commas rule), so the preview never shows a price the save would refuse.
      const figure = mode === 'fixed_markup' ? parseMoneyInput(typed, 'preview: the amount', 'The amount') : parseDecimalInput(typed, '8,4', 'preview: the percent', 'The percent');
      if (figure.startsWith('-')) return { cost, price: null };
      const item = await itemsRepo.getItemById(tx, actor.orgId, String(input.itemId));
      const pack = item ? packOf(item) : null;
      const r = pricesOfRule(
        { pricingMode: mode, rate: null, markupAmount: mode === 'fixed_markup' ? figure : null, markupPercent: mode === 'percent_markup' ? figure : null },
        cost,
        pack,
        pack !== null && input.unit === pack.unit,
      );
      return { cost, price: r?.piece ?? null, ...(r?.pack ? { packPrice: r.pack } : {}) };
    } catch {
      return { cost, price: null };
    }
  });
}
