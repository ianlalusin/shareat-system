/**
 * Customers and price lists. T-129, ADR-008 §2, §3, §11.
 *
 * ## ⛔ A retail diner is NOT a customer
 *
 * > **ADR-008 §11:** *"A `customers` row exists because there is a BALANCE or a credit
 * > relationship. A diner who pays at the point of sale has neither."*
 *
 * ⚠️ The test is not org-vs-individual. This module has nothing to do with à la carte orders.
 *
 * ## ⭐ The treatment is derived from the links
 *
 * `counterparty_store_id` → internal, eliminates. `counterparty_org_id` → inter-entity, real
 * revenue. Neither → external, real revenue. ⛔ `customer_group` never decides any of it.
 */
import { auditLogRepo, customersRepo, itemsRepo, type Tx } from '@shareat/db';
import type { CustomerGroup, CustomerTreatment, PricingMode } from '@shareat/db/schema';
import { authorize, can, type Actor } from '@shareat/auth';
import { gone, refuse } from '../shared/refusal';
import { parseDecimalInput, parseMoneyInput } from '../shared/money-input';
import { assertFieldRules } from '../shared/field-rules-assert';
import { CUSTOMER_ADD_RULES, CUSTOMER_RECONCILE_RULES, PRICE_LIST_ADD_RULES, PRICE_SET_RULES, PRICE_SETUP_RULES } from '../field-rules/customers';
import { compare, decimal, isZero, money, ZERO, type Decimal } from '@shareat/core/money';

export { treatmentOf } from '@shareat/db';
export * from './quote';

export interface CreateCustomerInput {
  name: string;
  address?: string | null;
  contactNo?: string | null;
  /** ⛔ At most ONE of these. Both is refused here and by a CHECK. */
  counterpartyStoreId?: string | null;
  counterpartyOrgId?: string | null;
  priceListId?: string | null;
  customerGroup?: CustomerGroup;
  notes?: string | null;
  /**
   * T-398 S5c. Days to pay, mirroring `suppliers.credit_terms_days`: RAW here and judged after `authorize` by the supplier's own rule
   * (a whole number, 0 to 365). `null`, absent or an empty box = none stated (NULL). Shown and kept for ageing; the credit gate never reads it.
   */
  creditTermsDays?: number | string | null;
}

/** The days-to-pay rule as a one-rule set: the SAME definition the add form's live check reads. */
const TERMS_RULE_SET = { form: CUSTOMER_ADD_RULES.form, creditTermsDays: CUSTOMER_ADD_RULES.creditTermsDays };

/**
 * Judges a customer's raw `creditTermsDays`. Absent, null and an empty box are NULL. Anything else (a whitespace-only box included, as for a
 * supplier) goes through the one field rule, which says its own sentence and never quotes the typed value.
 */
function judgeCreditTerms(raw: number | string | null | undefined): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const text = typeof raw === 'number' ? String(raw) : raw.trim();
  const days = assertFieldRules(TERMS_RULE_SET, { creditTermsDays: text }).creditTermsDays;
  return days === null || days === undefined ? null : Number(days);
}

export async function createCustomer(
  tx: Tx,
  actor: Actor,
  input: CreateCustomerInput,
): Promise<{ id: string; treatment: CustomerTreatment }> {
  const run = async (trx: Tx) => {
    // ⚠️ Admin. Who the business extends credit to, and whether a counterparty is one of its own
    // stores, decides whether a movement is revenue at all — that is a governance fact, not a daily
    // operation.
    // Ian, 22 Dec 2026: a cashier may add a customer (create_customer), active at once. But linking one to our own store or another company decides whether a sale is revenue at all,
    // so that part stays with manage_chart_of_accounts (checked below once the links are known).
    const mayManageChart = await can(trx, actor, 'manage_chart_of_accounts', {});
    await authorize(trx, actor, mayManageChart ? 'manage_chart_of_accounts' : 'create_customer', {});

    const name = input.name.trim();
    if (!name) throw refuse('createCustomer: a customer needs a name people will recognise.', 'A customer needs a name people will recognise.');

    const storeLink = input.counterpartyStoreId ?? null;
    const orgLink = input.counterpartyOrgId ?? null;
    // ⛔ A holder of create_customer alone adds EXTERNAL buyers only: this call refuses (AuthorizationError) before anything is written.
    if ((storeLink || orgLink) && !mayManageChart) await authorize(trx, actor, 'manage_chart_of_accounts', {});
    // Ian, 22 Dec 2026: price list, group and days to pay are the credit side's data. Refused (never silently dropped) when someone without manage_chart_of_accounts supplies them.
    if (!mayManageChart && (input.priceListId || input.creditTermsDays != null || input.customerGroup != null)) {
      throw refuse(
        'createCustomer: priceListId, creditTermsDays and customerGroup need manage_chart_of_accounts.',
        'Only an administrator can set a price list, a group or payment terms on a new customer. Leave them blank and an administrator can add them later.',
      );
    }
    // ⛔ ADR-008 §2. The CHECK refuses this too; refusing it here as well means the message explains
    // WHY rather than naming a constraint.
    if (storeLink && orgLink) {
      throw refuse(
        'createCustomer: a customer is either one of our own stores or another company, never ' +
          'both. One treatment eliminates the movement and the other books real revenue, so ' +
          'setting both would make it ambiguous — and nothing on any screen would look wrong.',
        'A customer is either one of our own stores or another company, never both. One treatment ' +
          'eliminates the movement and the other books real revenue, so setting both would make it ' +
          'ambiguous — and nothing on any screen would look wrong.',
      );
    }
    // ⚠️ Our OWN org is not a counterparty org. It would derive as an inter-entity sale to
    // ourselves — real revenue against no external party.
    if (orgLink && orgLink === actor.orgId) {
      throw refuse(
        'createCustomer: that is this organisation. A counterparty org is ANOTHER company — use ' +
          'the store link for one of our own stores.',
        'That is this organisation. A counterparty org is ANOTHER company — use the store link for ' +
          'one of our own stores.',
      );
    }

    // ⛔ DEF-747 (T-398 S7d, Ian 2026-10-29). Another company only when a franchise agreement joins the two, in either direction. One sentence for
    // "no such company" and "no agreement", and it names nobody, so this cannot be used to find out which companies exist.
    if (orgLink && !(await customersRepo.hasFranchiseAgreementWith(trx, actor.orgId, orgLink))) {
      throw refuse(
        'createCustomer: no franchise agreement joins this organisation and the company the customer was to be linked to.',
        'You can only link a customer to a company you have a franchise agreement with.',
      );
    }

    const creditTermsDays = judgeCreditTerms(input.creditTermsDays);

    const created = await customersRepo.insertCustomer(trx, {
      orgId: actor.orgId,
      name,
      address: input.address?.trim() || null,
      contactNo: input.contactNo?.trim() || null,
      counterpartyStoreId: storeLink,
      counterpartyOrgId: orgLink,
      priceListId: input.priceListId ?? null,
      customerGroup: input.customerGroup ?? 'wholesale',
      notes: input.notes?.trim() || null,
      creditTermsDays,
      createdBy: actor.personId,
    });
    return {
      id: created.id,
      treatment: customersRepo.treatmentOf({
        counterpartyStoreId: storeLink,
        counterpartyOrgId: orgLink,
      }),
    };
  };
  return run(tx);
}

/**
 * T-391 S4 (P7). Set a customer active or inactive. `createCustomer` makes every row active, so the master-data load
 * calls this right after it for a v1 record that was inactive. Gated on `manage_chart_of_accounts`; one `audit_log`
 * row, only when the status really changes.
 */
export async function setCustomerStatus(
  tx: Tx,
  actor: Actor,
  input: { customerId: string; status: 'active' | 'inactive'; source?: 'web' | 'etl' },
): Promise<void> {
  const run = async (trx: Tx) => {
    await authorize(trx, actor, 'manage_chart_of_accounts', {});
    const customer = await customersRepo.getById(trx, actor.orgId, input.customerId);
    if (!customer) throw gone(`setCustomerStatus: customer ${input.customerId} does not exist.`, 'customer');
    if (customer.status === input.status) return;
    await customersRepo.updateCustomer(trx, actor.orgId, customer.id, { status: input.status });
    await auditLogRepo.append(trx, actor.orgId, {
      actorPersonId: actor.personId,
      action: 'set_customer_status',
      storeId: null,
      entityId: customer.id,
      before: { status: customer.status },
      after: { status: input.status },
      source: input.source ?? 'web',
    });
  };
  return run(tx);
}

/**
 * T-713 (Ian, 13 Dec 2026). Choose the price list that prices ONE customer, or `null` = "use the default list" (the org's `is_default` list, T-649).
 * A trade order's default rate already resolves "the customer's own list, else the default list", so nothing else changes. Same gate as creating a
 * customer (`manage_chart_of_accounts`); the list must be this org's and not retired; one `audit_log` row, only when the list really changes.
 */
export async function setCustomerPriceList(
  tx: Tx,
  actor: Actor,
  input: { customerId: string; priceListId: string | null },
): Promise<void> {
  const run = async (trx: Tx) => {
    await authorize(trx, actor, 'manage_chart_of_accounts', {});
    const customer = await customersRepo.getById(trx, actor.orgId, input.customerId);
    if (!customer) throw gone(`setCustomerPriceList: customer ${input.customerId} does not exist.`, 'customer');
    if (input.priceListId !== null) {
      const list = await customersRepo.getPriceList(trx, actor.orgId, input.priceListId);
      if (!list) throw gone(`setCustomerPriceList: price list ${input.priceListId} does not exist.`, 'price list');
      if (list.retiredAt) {
        throw refuse(`setCustomerPriceList: ${list.name} is retired.`, `${list.name} is retired, so it cannot price a customer. Pick another list.`);
      }
    }
    if (customer.priceListId === input.priceListId) return; // nothing to change
    await customersRepo.updateCustomer(trx, actor.orgId, customer.id, { priceListId: input.priceListId });
    await auditLogRepo.append(trx, actor.orgId, {
      actorPersonId: actor.personId,
      action: 'customer.price_list_set',
      storeId: null,
      entityId: customer.id,
      before: { priceListId: customer.priceListId },
      after: { priceListId: input.priceListId },
      source: 'web',
    });
  };
  return run(tx);
}

/**
 * T-715 (Ian, 13 Dec 2026). Retire a customer: stop selling to them without losing them. A retired customer drops out of the trade-order picker and
 * `createTradeOrder` / `recordCharge` refuse them, but everything that settles what already exists still works: collections, write-offs, and dispatch
 * of an order that is already confirmed. A balance or open draft orders do NOT block it (the confirm step says what remains). Same gate as creating
 * a customer. One `audit_log` row, only when the status really changes. `reactivateCustomer` is the way back.
 */
async function setRetired(tx: Tx, actor: Actor, customerId: string, retire: boolean): Promise<void> {
  const name = retire ? 'retireCustomer' : 'reactivateCustomer';
  const run = async (trx: Tx) => {
    await authorize(trx, actor, 'manage_chart_of_accounts', {});
    const customer = await customersRepo.getById(trx, actor.orgId, customerId);
    if (!customer) throw gone(`${name}: customer ${customerId} does not exist.`, 'customer');
    const to = retire ? 'inactive' : 'active';
    if (customer.status === to) return; // nothing to change
    await customersRepo.updateCustomer(trx, actor.orgId, customer.id, { status: to });
    await auditLogRepo.append(trx, actor.orgId, {
      actorPersonId: actor.personId,
      action: retire ? 'customer.retired' : 'customer.reactivated',
      storeId: null,
      entityId: customer.id,
      before: { status: customer.status },
      after: { status: to },
      source: 'web',
    });
  };
  return run(tx);
}

export async function retireCustomer(tx: Tx, actor: Actor, input: { customerId: string }): Promise<void> {
  // Gate first, then judge the record (T-364 order). setRetired repeats the gate, which is harmless.
  await authorize(tx, actor, 'manage_chart_of_accounts', {});
  const customer = await customersRepo.getById(tx, actor.orgId, input.customerId);
  if (customer && customersRepo.treatmentOf(customer) === 'internal') {
    throw refuse(
      `retireCustomer: ${customer.name} is one of our own stores' customer records (counterpartyStoreId is set).`,
      "This is one of our own stores' customer records. It cannot be retired; close the store instead.",
    );
  }
  return setRetired(tx, actor, input.customerId, true);
}

export async function reactivateCustomer(tx: Tx, actor: Actor, input: { customerId: string }): Promise<void> {
  return setRetired(tx, actor, input.customerId, false);
}

/**
 * ⭐ **Stamp the reconciliation anchor** — ported from v1, where it means *"everything before this
 * date is considered settled."*
 *
 * ⚠️ **An attestation, not a balance.** It records that a named person agreed this customer owed
 * nothing on a named date, and it does NOT change when the ledger does — which is what makes a
 * later disagreement visible. Same shape as T-127's drawings close.
 *
 * ⛔ Refused while the customer still owes money: an anchor claiming zero against a real balance
 * would tell every aging report after it that a live debt was settled.
 */
export async function reconcileCustomer(
  tx: Tx,
  actor: Actor,
  input: { customerId: string; asOf: string },
): Promise<{ balanceAtStamp: string }> {
  const run = async (trx: Tx) => {
    await authorize(trx, actor, 'manage_chart_of_accounts', {});
    // T-440 / S9: the screen's own rule judges the box(es) AFTER the gate (T-364 order). Moved here from the action.
    assertFieldRules(CUSTOMER_RECONCILE_RULES, { asOf: input.asOf });
    const customer = await customersRepo.getById(trx, actor.orgId, input.customerId);
    if (!customer) throw gone(`reconcileCustomer: customer ${input.customerId} does not exist.`, 'customer');

    const balance = await customersRepo.balanceOf(trx, actor.orgId, customer.id);
    if (!isZero(money(balance))) {
      throw refuse(
        `reconcileCustomer: this customer owes ₱${balance}. An anchor says they were verified at ` +
          `ZERO on a date, so stamping one now would tell every later aging report that a live ` +
          `debt was settled.`,
        `This customer owes ₱${balance}. An anchor says they were verified at ZERO on a date, so ` +
          'stamping one now would tell every later aging report that a live debt was settled.',
      );
    }

    await customersRepo.updateCustomer(trx, actor.orgId, customer.id, {
      reconciledAsOf: input.asOf,
      reconciledAt: new Date(),
      reconciledBy: actor.personId,
    });
    return { balanceAtStamp: balance };
  };
  return run(tx);
}

// -------------------------------------------------------------------------------------
// Price lists
// -------------------------------------------------------------------------------------

/** T-701 S3. A list's default rule as typed: how, and the ONE figure that way uses (pesos, or a percent for percent_markup). */
export interface DefaultRuleInput {
  mode: PricingMode | string;
  figure: string;
}

/** Judge a typed default rule; the stored figure, or a refusal in words. Negative is allowed on a markup (a discount: Ian's R4), never on a fixed price. */
function parseDefaultRule(input: DefaultRuleInput | null | undefined, who: string): { mode: PricingMode; rate: Decimal<'14,4'> } {
  if (!input || (input.mode !== 'fixed' && input.mode !== 'fixed_markup' && input.mode !== 'percent_markup')) {
    throw refuse(`${who}: a price list needs a rule.`, 'Choose how the list prices an item with no row of its own: a fixed price, cost + an amount, or cost + a percent.');
  }
  const mode = input.mode;
  if (mode === 'percent_markup') {
    return { mode, rate: decimal(parseDecimalInput(input.figure, '8,4', `${who}: the percent over the cost`, 'The percent over the cost'), '14,4') };
  }
  const rate = parseMoneyInput(input.figure, `${who}: the ${mode === 'fixed' ? 'price' : 'amount over the cost'}`, mode === 'fixed' ? 'The price' : 'The amount over the cost');
  if (mode === 'fixed' && compare(rate, ZERO) < 0) throw refuse(`${who}: a fixed price cannot be negative.`, 'A fixed price cannot be negative.');
  return { mode, rate: decimal(rate, '14,4') };
}

export async function createPriceList(
  tx: Tx,
  actor: Actor,
  /** T-701 S3: `defaultRule` is what a NEW setup is made with (the form requires it, so a new list never leaves an item unpriced). Omitted = a list with no rule yet (item rows only). */
  input: { name: string; description?: string | null; defaultRule?: DefaultRuleInput | null },
): Promise<{ id: string }> {
  const run = async (trx: Tx) => {
    await authorize(trx, actor, 'manage_chart_of_accounts', {});
    // T-440 / S9: the screen's own rule judges the box(es) AFTER the gate (T-364 order). Moved here from the action.
    // T-701 S3: a list made WITH a rule is judged by the setup form's rules (name + rule); one made without (item rows only) by the name rule alone.
    if (input.defaultRule === undefined) assertFieldRules(PRICE_LIST_ADD_RULES, { name: input.name });
    else assertFieldRules(PRICE_SETUP_RULES, { name: input.name, defaultMode: input.defaultRule?.mode ?? '', defaultRate: input.defaultRule?.figure ?? '' });
    const name = input.name.trim();
    if (!name) throw refuse('createPriceList: a price list needs a name.', 'A price list needs a name.');
    const rule = input.defaultRule === undefined ? null : parseDefaultRule(input.defaultRule, 'createPriceList');
    const created = await customersRepo.insertPriceList(trx, {
      orgId: actor.orgId,
      name,
      description: input.description?.trim() || null,
      createdBy: actor.personId,
      defaultMode: rule?.mode ?? null,
      defaultRate: rule?.rate ?? null,
    });
    if (rule) {
      await auditLogRepo.append(trx, actor.orgId, {
        actorPersonId: actor.personId,
        action: 'price_list.default_rule_set',
        storeId: null,
        entityId: created.id,
        before: { defaultMode: null, defaultRate: null },
        after: { defaultMode: rule.mode, defaultRate: rule.rate },
        source: 'web',
      });
    }
    return created;
  };
  return run(tx);
}

/**
 * T-701 S3 (R5, R9). Set or change a price list's DEFAULT rule: what an item with no row of its own on the list is charged. `rule: null` clears it (the list then
 * prices only the items with a row). Gate `manage_price_lists` (the Price setups tab's own right). Audited with before and after; a change to the same rule writes nothing.
 */
export async function setPriceListDefaultRule(tx: Tx, actor: Actor, input: { priceListId: string; rule: DefaultRuleInput | null }): Promise<void> {
  const run = async (trx: Tx) => {
    await authorize(trx, actor, 'manage_price_lists', {});
    const list = await customersRepo.getPriceList(trx, actor.orgId, input.priceListId);
    if (!list) throw gone(`setPriceListDefaultRule: price list ${input.priceListId} does not exist.`, 'price list');
    if (list.retiredAt) throw refuse(`setPriceListDefaultRule: ${list.name} is retired.`, `${list.name} is retired, so its rule cannot change.`);
    const next = input.rule === null ? null : parseDefaultRule(input.rule, 'setPriceListDefaultRule');
    const before = { defaultMode: list.defaultMode, defaultRate: list.defaultRate };
    if (before.defaultMode === (next?.mode ?? null) && (before.defaultRate === null ? null : Number(before.defaultRate)) === (next ? Number(next.rate) : null)) return;
    await customersRepo.setPriceListDefaultRule(trx, actor.orgId, list.id, next);
    await auditLogRepo.append(trx, actor.orgId, {
      actorPersonId: actor.personId,
      action: 'price_list.default_rule_set',
      storeId: null,
      entityId: list.id,
      before,
      after: { defaultMode: next?.mode ?? null, defaultRate: next?.rate ?? null },
      source: 'web',
    });
  };
  return run(tx);
}

/**
 * T-718 (Ian, 13 Dec 2026: "i want to rename a pricelist"). Change a price list's name. Same gate and same name rule as `createPriceList`; a name another
 * list of the org already holds is refused with a sentence (the unique index would otherwise throw a raw error). A retired list may be renamed. One
 * `audit_log` row (`price_list.renamed`), only when the name really changes.
 */
export async function renamePriceList(tx: Tx, actor: Actor, input: { priceListId: string; name: string }): Promise<void> {
  const run = async (trx: Tx) => {
    await authorize(trx, actor, 'manage_chart_of_accounts', {});
    assertFieldRules(PRICE_LIST_ADD_RULES, { name: input.name });
    const name = input.name.trim();
    if (!name) throw refuse('renamePriceList: a price list needs a name.', 'A price list needs a name.');
    const list = await customersRepo.getPriceList(trx, actor.orgId, input.priceListId);
    if (!list) throw gone(`renamePriceList: price list ${input.priceListId} does not exist.`, 'price list');
    if (list.name === name) return; // nothing to change
    if (await customersRepo.priceListNameTaken(trx, actor.orgId, name, list.id)) {
      throw refuse(`renamePriceList: the name ${name} is taken.`, `Another price list is already called ${name}. Pick a different name.`);
    }
    await customersRepo.renamePriceList(trx, actor.orgId, list.id, name);
    await auditLogRepo.append(trx, actor.orgId, {
      actorPersonId: actor.personId,
      action: 'price_list.renamed',
      storeId: null,
      entityId: list.id,
      before: { name: list.name },
      after: { name },
      source: 'web',
    });
  };
  return run(tx);
}

/** ⭐ Re-quoting an item REPLACES its rate. A price list holds one rate per item, not a history. */
export async function setPrice(
  tx: Tx,
  actor: Actor,
  input: {
    priceListId: string;
    /** ⭐ T-145: a real item, not an opaque code. The name comes from the item. */
    itemId: string;
    /** T-649: how the price is worked out. Omitted = `fixed` (every caller before T-649). Only the figure this mode uses is read; the others are ignored. */
    mode?: PricingMode;
    /** `fixed`: the peso rate. */
    rate?: string | null;
    /** `fixed_markup`: pesos added to the delivery cost. */
    markupAmount?: string | null;
    /** `percent_markup`: percent added to the delivery cost. */
    markupPercent?: string | null;
    unit?: string | null;
  },
): Promise<void> {
  const run = async (trx: Tx) => {
    await authorize(trx, actor, 'manage_chart_of_accounts', {});
    // T-440 / S9: the screen's own rule judges the box(es) AFTER the gate (T-364 order). Moved here from the action.
    const mode = input.mode ?? 'fixed';
    if (mode !== 'fixed' && mode !== 'fixed_markup' && mode !== 'percent_markup') {
      throw refuse(`setPrice: ${String(mode)} is not a pricing mode.`, 'Choose how the price is worked out.');
    }
    assertFieldRules(PRICE_SET_RULES, {
      itemId: input.itemId,
      pricingMode: mode,
      rate: input.rate ?? '',
      markupAmount: input.markupAmount ?? '',
      markupPercent: input.markupPercent ?? '',
    });
    const list = await customersRepo.getPriceList(trx, actor.orgId, input.priceListId);
    if (!list) throw gone(`setPrice: price list ${input.priceListId} does not exist.`, 'price list');

    const item = await itemsRepo.getItemById(trx, actor.orgId, input.itemId);
    if (!item) throw gone(`setPrice: item ${input.itemId} does not exist.`, 'item');
    if (item.status !== 'active') {
      throw refuse(`setPrice: ${item.name} is inactive — reactivate it before quoting a rate.`, `${item.name} is inactive — reactivate it before quoting a rate.`);
    }
    // ⭐ T-149, and the reason this task exists: nothing previously stopped someone quoting cooked
    // food to a franchisee. A price list is a wholesale instrument, so an item on one must be
    // something we actually sell wholesale.
    // ⚠️ ANYWHERE in the org, not at one store: a price list is an org-wide rate card, not a
    // per-branch one. If Lipa sells bulgogi sauce wholesale, the rate is quotable.
    const wholesaleSomewhere = await itemsRepo.sellableWholesaleAnywhere(trx, actor.orgId, item.id);
    if (!wholesaleSomewhere) {
      throw refuse(
        `setPrice: ${item.name} is not sold wholesale, so it cannot go on a price list. A bento ` +
          'box is sold à la carte and not to a franchisee. Mark it wholesale-sellable first if ' +
          'that is genuinely what you mean.',
        `${item.name} is not sold wholesale, so it cannot go on a price list. A bento box is sold ` +
          'à la carte and not to a franchisee. Mark it wholesale-sellable first if that is ' +
          'genuinely what you mean.',
      );
    }
    // ⚠️ Zero is allowed — a genuinely free line exists (a sample, a promotional unit) and refusing
    // it would push people to enter 0.01. Negative is not: that is a discount, not a price.
    // Only the chosen mode's figure is parsed and stored; the shape CHECK (0289) holds the other two at NULL.
    const rate = mode === 'fixed' ? parseMoneyInput(input.rate ?? '', 'setPrice: the rate', 'The rate') : null;
    if (rate !== null && compare(rate, ZERO) < 0) {
      throw refuse('setPrice: a rate cannot be negative. A negative price is a discount.', 'A rate cannot be negative. A negative price is a discount.');
    }
    const markupAmount = mode === 'fixed_markup' ? parseMoneyInput(input.markupAmount ?? '', 'setPrice: the markup amount', 'The amount over the delivery cost') : null;
    const markupPercent = mode === 'percent_markup' ? parseDecimalInput(input.markupPercent ?? '', '8,4', 'setPrice: the markup percent', 'The percent over the delivery cost') : null;
    // A markup is "never below the cost": negative is refused here as well as by the field rule and the CHECK.
    if ((markupAmount !== null && compare(markupAmount, ZERO) < 0) || markupPercent?.startsWith('-')) {
      throw refuse('setPrice: a markup cannot be negative.', 'A markup cannot be negative.');
    }

    await customersRepo.upsertPriceListItem(trx, {
      orgId: actor.orgId,
      priceListId: list.id,
      itemId: item.id,
      pricingMode: mode,
      rate,
      markupAmount,
      markupPercent,
      unit: input.unit?.trim() || null,
    });
  };
  return run(tx);
}

/** A unique violation (23505) on `price_lists_one_default_per_org_key`, however deep the driver wrapped it. */
function isDefaultListRace(err: unknown): boolean {
  for (let e: unknown = err, i = 0; e && i < 4; i++, e = (e as { cause?: unknown }).cause) {
    const x = e as { code?: string; constraint_name?: string };
    if (x.code === '23505' && x.constraint_name === 'price_lists_one_default_per_org_key') return true;
  }
  return false;
}

/**
 * T-649. Make one price list the default (what a customer with no list of their own is priced from), or clear the default (`priceListId: null`).
 * The old default is cleared and the new one set in this one transaction; a retired list cannot be the default. Same capability as editing price lists.
 */
export async function setDefaultPriceList(tx: Tx, actor: Actor, input: { priceListId: string | null }): Promise<void> {
  const run = async (trx: Tx) => {
    await authorize(trx, actor, 'manage_chart_of_accounts', {});
    if (input.priceListId !== null) {
      const list = await customersRepo.getPriceList(trx, actor.orgId, input.priceListId);
      if (!list) throw gone(`setDefaultPriceList: price list ${input.priceListId} does not exist.`, 'price list');
      if (list.retiredAt) {
        throw refuse(`setDefaultPriceList: ${list.name} is retired.`, `${list.name} is retired, so it cannot be the default list.`);
      }
    }
    const before = await customersRepo.getDefaultPriceList(trx, actor.orgId);
    if ((before?.id ?? null) === input.priceListId) return; // nothing to change
    try {
      await customersRepo.setDefaultPriceList(trx, actor.orgId, input.priceListId);
    } catch (err) {
      // A concurrent swap landed on the one-default-per-org unique index between our clear and our set: say it in words.
      if (isDefaultListRace(err)) throw refuse('setDefaultPriceList: concurrent change of the default list', 'Another person changed the default list just now. Reload and try again.');
      throw err;
    }
    await auditLogRepo.append(trx, actor.orgId, {
      actorPersonId: actor.personId,
      action: 'price_list.default_set',
      storeId: null,
      entityId: input.priceListId ?? before!.id,
      before: { defaultListId: before?.id ?? null },
      after: { defaultListId: input.priceListId },
      source: 'web',
    });
  };
  return run(tx);
}
