/**
 * The only place SQL is written for customers and price lists. T-129.
 *
 * ⭐ `balanceOf` is why there is no `outstanding_balance` column. v1 keeps one on `ARCustomerPlain`
 * and another on `ApSupplierPlain` (DEF-075). Here it is summed from `1210` by party from day one,
 * so there is never a column for T-131 (AR) to have to remove.
 */
import { and, asc, eq, inArray, isNull, ne, sql, type SQL } from 'drizzle-orm';
import type { Decimal, Money } from '@shareat/core/money';
import type { Tx } from '../client';
import type { SafeInsert } from './numeric-input';
import { LIST_PAGE_SIZE, clampPage, searchCondition, type Paged } from './list-search';
import { recordGone } from './record-gone';
import {
  customers,
  priceListItems,
  priceLists,
  type CustomerGroup,
  type CustomerStatus,
  type CustomerTreatment,
} from '../../schema/customers';
import type { PricingMode } from '../../schema/items';

export const AR_CONTROL_CODE = '1210';
export const PARTY_TYPE = 'customer';

export interface CustomerRow {
  id: string;
  orgId: string;
  name: string;
  address: string | null;
  contactNo: string | null;
  counterpartyStoreId: string | null;
  counterpartyOrgId: string | null;
  priceListId: string | null;
  /** T-132. NULL means no limit set — which is not the same as a limit of zero. */
  creditLimit: string | null;
  /** T-398 S5c. Days the customer has to pay: shown and kept for ageing, NEVER an input to the credit gate. NULL = none stated. */
  creditTermsDays: number | null;
  customerGroup: CustomerGroup;
  status: CustomerStatus;
  notes: string | null;
  reconciledAsOf: string | null;
  reconciledAt: Date | null;
  reconciledBy: string | null;
  createdBy: string;
  createdAt: Date;
}

/**
 * ⭐ **The treatment is DERIVED from the links, never stored** — ADR-008 §2.
 *
 * ⛔ A declared `is_internal` flag beside the link would be a second copy of the same fact, free to
 * drift, and it would drift silently. Deriving is right here (unlike `normal_balance`, bible row 39,
 * which is declared) because this reads a FOREIGN KEY rather than guessing from a name.
 *
 * ⚠️ The database already refuses both links at once, so this cannot be ambiguous — see the
 * `customers_one_counterparty_check` CHECK.
 */
export function treatmentOf(
  customer: Pick<CustomerRow, 'counterpartyStoreId' | 'counterpartyOrgId'>,
): CustomerTreatment {
  if (customer.counterpartyStoreId) return 'internal';
  if (customer.counterpartyOrgId) return 'inter_entity';
  return 'external';
}

export async function insertCustomer(
  tx: Tx,
  input: {
    orgId: string;
    name: string;
    address: string | null;
    contactNo: string | null;
    counterpartyStoreId: string | null;
    counterpartyOrgId: string | null;
    priceListId: string | null;
    customerGroup: CustomerGroup;
    notes: string | null;
    creditTermsDays?: number | null;
    createdBy: string;
  },
): Promise<{ id: string }> {
  const [row] = await tx.insert(customers).values(input).returning({ id: customers.id });
  return row!;
}

export async function getById(tx: Tx, orgId: string, id: string): Promise<CustomerRow | undefined> {
  const [row] = await tx
    .select()
    .from(customers)
    .where(and(eq(customers.id, id), eq(customers.orgId, orgId)))
    .limit(1);
  return row as CustomerRow | undefined;
}

/**
 * T-433 S3. `SELECT ... FOR UPDATE` on the customer row, so two charges for ONE buyer queue: the second reads the
 * open balance only after the first has committed. Take it BEFORE reading exposure, in the transaction that posts.
 */
export async function lockForCredit(tx: Tx, orgId: string, id: string): Promise<void> {
  await tx.execute(sql`select id from customers where id = ${id} and org_id = ${orgId} for update`);
}

export async function listCustomers(tx: Tx, orgId: string): Promise<CustomerRow[]> {
  const rows = await tx
    .select()
    .from(customers)
    .where(eq(customers.orgId, orgId))
    .orderBy(asc(customers.name));
  return rows as CustomerRow[];
}

/** T-737 S4: id -> name for just these customers (the aging report names the few it lists, it does not load every customer). */
export async function customerNames(tx: Tx, orgId: string, ids: readonly string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await tx.select({ id: customers.id, name: customers.name }).from(customers).where(and(eq(customers.orgId, orgId), inArray(customers.id, [...ids])));
  return new Map(rows.map((r) => [r.id, r.name]));
}

/** T-435: the comma-separated bound ids of a store list (callers handle the empty list: an empty `in ()` is a syntax error). */
function storeList(storeIds: readonly string[]) {
  return sql.join(storeIds.map((i) => sql`${i}`), sql`, `);
}

/**
 * T-435 (Ian Q1: no cross-branch customers). The customers a viewer holding `storeIds` may see: any AR row (charge or
 * collection) at one of those stores, or a counterparty store that is one of them, or NO AR rows anywhere.
 */
/** The WHERE fragment (on `customers c`) of `visibleCustomerIds`, so the register's page query and the id set cannot disagree. */
function visibleToStores(storeIds: readonly string[]): SQL {
  const none = storeIds.length === 0;
  return sql`(
        ${none ? sql`false` : sql`c.counterparty_store_id in (${storeList(storeIds)})`}
        or exists (select 1 from ar_charges ch where ch.customer_id = c.id and ${none ? sql`false` : sql`ch.store_id in (${storeList(storeIds)})`})
        or exists (select 1 from ar_collections co where co.customer_id = c.id and ${none ? sql`false` : sql`co.store_id in (${storeList(storeIds)})`})
        or (
          not exists (select 1 from ar_charges ch2 where ch2.customer_id = c.id)
          and not exists (select 1 from ar_collections co2 where co2.customer_id = c.id)
        )
      )`;
}

export async function visibleCustomerIds(tx: Tx, orgId: string, storeIds: readonly string[]): Promise<Set<string>> {
  const rows = (await tx.execute(sql`
    select c.id as id
    from customers c
    where c.org_id = ${orgId}
      and ${visibleToStores(storeIds)}
  `)) as unknown as Record<string, string>[];
  return new Set(rows.map((r) => String(r.id)));
}

export async function getByIdInScope(
  tx: Tx,
  orgId: string,
  id: string,
  storeIds: readonly string[],
): Promise<CustomerRow | undefined> {
  const row = await getById(tx, orgId, id);
  if (!row) return undefined;
  return (await visibleCustomerIds(tx, orgId, storeIds)).has(id) ? row : undefined;
}

export async function updateCustomer(
  tx: Tx,
  orgId: string,
  id: string,
  values: Partial<{
    name: string;
    address: string | null;
    contactNo: string | null;
    priceListId: string | null;
    customerGroup: CustomerGroup;
    status: CustomerStatus;
    notes: string | null;
    reconciledAsOf: string | null;
    reconciledAt: Date | null;
    reconciledBy: string | null;
  }>,
): Promise<void> {
  const updated = await tx
    .update(customers)
    .set({ ...values, updatedAt: sql`now()` })
    .where(and(eq(customers.id, id), eq(customers.orgId, orgId)))
    .returning({ id: customers.id });
  if (updated.length === 0) {
    throw recordGone(`updateCustomer: customer ${id} does not exist in org ${orgId}`, 'customer');
  }
}

// -------------------------------------------------------------------------------------
// ⭐ Derived — the balance, from the ledger
// -------------------------------------------------------------------------------------

/**
 * What this customer owes, summed from `1210`.
 *
 * ⚠️ Reversed entries are INCLUDED: they and their originals net to zero, so counting both is
 * correct and counting only one is not.
 *
 * ⚠️ **Nothing posts to `1210` yet** — AR is T-131. This returns `0.00` for everyone today, and
 * that is the point: the figure is derived from the day the table exists, so AR has no column to
 * remove when it arrives.
 */
export async function balanceOf(tx: Tx, orgId: string, customerId: string): Promise<string> {
  const [row] = (await tx.execute(sql`
    select coalesce(sum(jl.debit - jl.credit), 0)::text as balance
    from journal_lines jl
    join journal_entries je on je.id = jl.entry_id
    join accounts a on a.id = jl.account_id
    where je.org_id = ${orgId}
      and jl.party_type = ${PARTY_TYPE}
      and jl.party_id = ${customerId}
      and a.code = ${AR_CONTROL_CODE}
      and je.status <> 'draft'
  `)) as unknown as Record<string, string>[];
  return Number(row?.balance ?? 0).toFixed(2);
}

/** T-715. Draft trade orders still open for one customer (the retire confirm says how many remain). All stores: a draft belongs to whoever holds it. */
export async function draftOrderCount(tx: Tx, orgId: string, customerId: string): Promise<number> {
  const [row] = (await tx.execute(sql`
    select count(*)::int as n from trade_orders where org_id = ${orgId} and customer_id = ${customerId} and status = 'draft'
  `)) as unknown as { n: number }[];
  return Number(row?.n ?? 0);
}

/** T-715. How the customers register can be ordered. `name` is the default. */
export const CUSTOMER_SORTS = ['name', 'owed', 'orders', 'last_order', 'newest'] as const;
export type CustomerSort = (typeof CUSTOMER_SORTS)[number];

/** What the register shows beside a customer, at the viewer's own stores. */
export interface CustomerStats {
  /** What the customer owes (1210), summed from the ledger. */
  balance: string;
  /** Trade orders that are not void. A draft counts: it is an order somebody started. */
  orderCount: number;
  /** Date of the latest such order (YYYY-MM-DD), or null when there is none. */
  lastOrderDate: string | null;
}

/** The two grouped sub-selects joined to `customers c` (aliases `b` = ledger balance, `o` = orders). The register page's owed / orders / last order. */
function statsJoins(orgId: string, storeIds: readonly string[]): SQL {
  const inStores = (col: SQL) => (storeIds.length === 0 ? sql`false` : sql`${col} in (${storeList(storeIds)})`);
  return sql`
    left join (
      select jl.party_id, sum(jl.debit - jl.credit) as balance
      from journal_lines jl
      join journal_entries je on je.id = jl.entry_id
      join accounts a on a.id = jl.account_id
      where je.org_id = ${orgId}
        and jl.party_type = ${PARTY_TYPE}
        and a.code = ${AR_CONTROL_CODE}
        and je.status <> 'draft'
        and ${inStores(sql`jl.store_id`)}
      group by jl.party_id
    ) b on b.party_id = c.id::text
    left join (
      select t.customer_id, count(*) as orders, max(t.order_date) as last_order
      from trade_orders t
      where t.org_id = ${orgId}
        and t.status <> 'void'
        and ${inStores(sql`t.store_id`)}
      group by t.customer_id
    ) o on o.customer_id = c.id`;
}

export type RegisterStatus = 'active' | 'retired' | 'all';
export interface RegisterFilter {
  /** The search box: every word in the name or the contact number. */
  q?: string;
  status?: RegisterStatus;
  sort?: CustomerSort;
  page?: number;
  pageSize?: number;
}
export interface RegisterPage extends Paged<CustomerRow & CustomerStats> {
  /** Customers at the viewer's stores by status, whatever the search says (the chips). */
  counts: Record<RegisterStatus, number>;
}

/** The status chip and the search of the register as one WHERE fragment on `customers c` (also what the EXPLAIN test plans). */
export function registerMatched(filter: Pick<RegisterFilter, 'q' | 'status'>): SQL {
  const status = filter.status ?? 'active';
  return sql.join(
    [
      status === 'active' ? sql`c.status = 'active'` : status === 'retired' ? sql`c.status <> 'active'` : sql`true`,
      searchCondition(filter.q ?? '', [sql`lower(c.name)`, sql`lower(c.contact_no)`]) ?? sql`true`,
    ],
    sql` and `,
  );
}

/**
 * T-737 S2. One page of the customers register, in SQL: the stores the viewer holds (`visibleToStores`), the status chip, the search
 * (name / contact number: customers_name_trgm_idx, customers_contact_trgm_idx) and the sort - owed / orders / last order come from
 * the grouped sub-selects of `statsJoins`, so the order is true across every page, not just the one shown. A page past the end is the last page.
 * Ties fall back to the name. ⚠️ Under RLS the app role reads the org's customers through the org btree and filters (spec ruling 6).
 */
export async function listRegisterPage(tx: Tx, orgId: string, storeIds: readonly string[], filter: RegisterFilter = {}): Promise<RegisterPage> {
  const pageSize = filter.pageSize ?? LIST_PAGE_SIZE;
  const status = filter.status ?? 'active';
  const sort = filter.sort ?? 'name';
  const matched = registerMatched({ ...filter, status });
  const [c] = (await tx.execute(sql`
    select count(*) filter (where c.status = 'active')::int as active,
           count(*) filter (where c.status <> 'active')::int as retired,
           count(*)::int as everyone,
           count(*) filter (where ${matched})::int as matched
    from customers c
    where c.org_id = ${orgId} and ${visibleToStores(storeIds)}
  `)) as unknown as { active: number; retired: number; everyone: number; matched: number }[];
  const total = Number(c?.matched ?? 0);
  const counts = { active: Number(c?.active ?? 0), retired: Number(c?.retired ?? 0), all: Number(c?.everyone ?? 0) };
  const page = clampPage(filter.page ?? 1, total, pageSize);
  const order: Record<CustomerSort, SQL> = {
    name: sql`lower(c.name)`,
    owed: sql`coalesce(b.balance, 0) desc, lower(c.name)`,
    orders: sql`coalesce(o.orders, 0) desc, lower(c.name)`,
    last_order: sql`o.last_order desc nulls last, lower(c.name)`,
    newest: sql`c.created_at desc, lower(c.name)`,
  };
  const picked = (await tx.execute(sql`
    select c.id as id,
           coalesce(b.balance, 0)::text as balance,
           coalesce(o.orders, 0)::int as orders,
           o.last_order::text as last_order
    from customers c
    ${statsJoins(orgId, storeIds)}
    where c.org_id = ${orgId} and ${visibleToStores(storeIds)} and ${matched}
    order by ${order[sort]}, c.id
    limit ${pageSize} offset ${(page - 1) * pageSize}
  `)) as unknown as { id: string; balance: string; orders: number; last_order: string | null }[];
  const ids = picked.map((r) => String(r.id));
  const byId = new Map(
    ids.length === 0 ? [] : ((await tx.select().from(customers).where(and(eq(customers.orgId, orgId), inArray(customers.id, ids)))) as CustomerRow[]).map((r) => [r.id, r] as const),
  );
  const rows = picked.map((r) => ({
    ...byId.get(String(r.id))!,
    balance: Number(r.balance ?? 0).toFixed(2),
    orderCount: Number(r.orders ?? 0),
    lastOrderDate: r.last_order ? String(r.last_order) : null,
  }));
  return { rows, total, page, pageSize, counts };
}

// -------------------------------------------------------------------------------------
// Price lists
// -------------------------------------------------------------------------------------

export interface PriceListRow {
  id: string;
  orgId: string;
  name: string;
  description: string | null;
  retiredAt: Date | null;
  /** T-649. The list a customer with no list of its own uses. */
  isDefault: boolean;
  /** T-701 S3. The list default rule: both set or both null (CHECK). `defaultRate` is pesos, or a percent for percent_markup. */
  defaultMode: PricingMode | null;
  defaultRate: string | null;
  createdBy: string;
  createdAt: Date;
}

export interface PriceListItemRow {
  id: string;
  orgId: string;
  priceListId: string;
  /** ⭐ T-145: the FK that replaced an opaque `item_code`. */
  itemId: string;
  /** T-649. How the price is worked out; `rate` is set only for `fixed`, the markups only for their own mode. */
  pricingMode: PricingMode;
  rate: string | null;
  markupAmount: string | null;
  markupPercent: string | null;
  unit: string | null;
  /** T-795. The item's pack columns, joined, so a row can be priced by the pack. */
  purchaseUnit?: string | null;
  purchaseFactor?: string | null;
  /** Joined from `items` — the name and code belong to the item, never copied onto the rate. */
  itemName?: string;
  itemCode?: string;
  baseUnit?: string;
}

export async function insertPriceList(
  tx: Tx,
  input: { orgId: string; name: string; description: string | null; createdBy: string; defaultMode?: PricingMode | null; defaultRate?: Decimal<'14,4'> | null },
): Promise<{ id: string }> {
  const [row] = await tx.insert(priceLists).values(input).returning({ id: priceLists.id });
  return row!;
}

/** T-718. A list of this org holding exactly this name (any state), other than `exceptId` - the `price_lists_org_name_key` unique index, asked first so the refusal can be a sentence. */
export async function priceListNameTaken(tx: Tx, orgId: string, name: string, exceptId: string): Promise<boolean> {
  const rows = await tx.select({ id: priceLists.id }).from(priceLists).where(and(eq(priceLists.orgId, orgId), eq(priceLists.name, name), ne(priceLists.id, exceptId))).limit(1);
  return rows.length > 0;
}

/** T-701 S3. Set (or clear, both null) a list's default rule. The caller has validated the figure. */
export async function setPriceListDefaultRule(tx: Tx, orgId: string, id: string, rule: { mode: PricingMode; rate: Decimal<'14,4'> } | null): Promise<void> {
  await tx
    .update(priceLists)
    .set({ defaultMode: rule?.mode ?? null, defaultRate: rule?.rate ?? null, updatedAt: sql`now()` })
    .where(and(eq(priceLists.orgId, orgId), eq(priceLists.id, id)));
}

/** T-718. Change a price list's name. The caller has already read the list and checked the name. */
export async function renamePriceList(tx: Tx, orgId: string, id: string, name: string): Promise<void> {
  await tx.update(priceLists).set({ name, updatedAt: sql`now()` }).where(and(eq(priceLists.orgId, orgId), eq(priceLists.id, id)));
}

export async function listPriceLists(
  tx: Tx,
  orgId: string,
  filter: { includeRetired?: boolean } = {},
): Promise<PriceListRow[]> {
  const conditions = [eq(priceLists.orgId, orgId)];
  if (!filter.includeRetired) conditions.push(isNull(priceLists.retiredAt));
  const rows = await tx
    .select()
    .from(priceLists)
    .where(and(...conditions))
    .orderBy(asc(priceLists.name));
  return rows as PriceListRow[];
}

export async function getPriceList(
  tx: Tx,
  orgId: string,
  id: string,
): Promise<PriceListRow | undefined> {
  const [row] = await tx
    .select()
    .from(priceLists)
    .where(and(eq(priceLists.id, id), eq(priceLists.orgId, orgId)))
    .limit(1);
  return row as PriceListRow | undefined;
}

/** T-371 C2 — `rate` is a `(14,2)` brand, minted by `money()`/`decimal()`; nothing else may stand in for it. */
export type UpsertPriceListItemInput = Pick<
  SafeInsert<typeof priceListItems>,
  'orgId' | 'priceListId' | 'itemId'
> & {
  /** T-649. Exactly the figure the mode uses is set; the others are null (the shape CHECK refuses anything else). */
  pricingMode: PricingMode;
  rate: Money | null;
  markupAmount: Money | null;
  markupPercent: Decimal<'8,4'> | null;
  /** The unit this LIST quotes in, when it differs from the item's base unit. */
  unit: string | null;
};

/**
 * ⭐ Upsert on `(price_list_id, item_id)` — re-quoting an item is a NEW RATE, not a second row.
 *
 * ⭐ **T-145 simplified this.** It used to `coalesce` `itemName` so that re-pricing with just a
 * code and a number did not blank the label — a real bug caught in the browser, where a ₱380
 * "Pork belly / kg" came back as a bare code at ₱410. That whole class of bug is gone: the name
 * now lives on the `items` row and a price list holds only the rate. There is nothing left here
 * to blank.
 */
export async function upsertPriceListItem(tx: Tx, input: UpsertPriceListItemInput): Promise<void> {
  await tx
    .insert(priceListItems)
    .values(input)
    .onConflictDoUpdate({
      target: [priceListItems.priceListId, priceListItems.itemId],
      set: {
        pricingMode: input.pricingMode,
        rate: input.rate,
        markupAmount: input.markupAmount,
        markupPercent: input.markupPercent,
        // The rate always replaces — that is the point of a re-quote. The unit only replaces
        // when a new one is supplied.
        unit: sql`coalesce(${input.unit}, ${priceListItems.unit})`,
        updatedAt: sql`now()`,
      },
    });
}

const PRICE_LIST_ITEM_SELECT = sql`pli.id, pli.org_id, pli.price_list_id, pli.item_id, pli.pricing_mode, pli.rate::text as rate,
           pli.markup_amount::text as markup_amount, pli.markup_percent::text as markup_percent, pli.unit,
           i.name as item_name, i.code as item_code, i.base_unit, i.purchase_unit, i.purchase_factor::text as purchase_factor`;

// ⚠️ A raw `execute` returns the driver's own snake_case keys — unlike `.select()`, which maps
// to the schema's camelCase. Mapping explicitly rather than casting: a cast here compiles and
// then hands every caller `undefined` under a correct-looking type.
function toPriceListItemRow(r: Record<string, string | null>): PriceListItemRow {
  return {
    id: String(r.id),
    orgId: String(r.org_id),
    priceListId: String(r.price_list_id),
    itemId: String(r.item_id),
    pricingMode: r.pricing_mode as PricingMode,
    rate: r.rate == null ? null : Number(r.rate).toFixed(2),
    markupAmount: r.markup_amount == null ? null : Number(r.markup_amount).toFixed(2),
    // numeric(8,4) text keeps its own scale ('7.0000'); the figure is exact as stored.
    markupPercent: r.markup_percent ?? null,
    unit: r.unit ?? null,
    itemName: String(r.item_name),
    itemCode: String(r.item_code),
    baseUnit: String(r.base_unit),
    purchaseUnit: r.purchase_unit ?? null,
    purchaseFactor: r.purchase_factor ?? null,
  };
}

export async function listPriceListItems(
  tx: Tx,
  orgId: string,
  priceListId: string,
): Promise<PriceListItemRow[]> {
  const rows = (await tx.execute(sql`
    select ${PRICE_LIST_ITEM_SELECT}
    from price_list_items pli
    join items i on i.id = pli.item_id
    where pli.org_id = ${orgId} and pli.price_list_id = ${priceListId}
    order by i.name asc
  `)) as unknown as Record<string, string | null>[];
  return rows.map(toPriceListItemRow);
}

/** T-649. One item's row on one list, or undefined when the list does not carry it. */
export async function getPriceListItem(
  tx: Tx,
  orgId: string,
  priceListId: string,
  itemId: string,
): Promise<PriceListItemRow | undefined> {
  const [row] = (await tx.execute(sql`
    select ${PRICE_LIST_ITEM_SELECT}
    from price_list_items pli
    join items i on i.id = pli.item_id
    where pli.org_id = ${orgId} and pli.price_list_id = ${priceListId} and pli.item_id = ${itemId}
    limit 1
  `)) as unknown as Record<string, string | null>[];
  return row ? toPriceListItemRow(row) : undefined;
}

/** T-649. The org's default price list (not retired), or undefined when none is set. */
export async function getDefaultPriceList(tx: Tx, orgId: string): Promise<PriceListRow | undefined> {
  const [row] = await tx
    .select()
    .from(priceLists)
    .where(and(eq(priceLists.orgId, orgId), eq(priceLists.isDefault, true), isNull(priceLists.retiredAt)))
    .limit(1);
  return row as PriceListRow | undefined;
}

/**
 * T-649. Make `id` the org's default list, or clear the default when `id` is null. Clears first, then sets, in the caller's transaction:
 * the partial unique index (one default per org) would refuse the other order.
 */
export async function setDefaultPriceList(tx: Tx, orgId: string, id: string | null): Promise<void> {
  await tx
    .update(priceLists)
    .set({ isDefault: false, updatedAt: sql`now()` })
    .where(and(eq(priceLists.orgId, orgId), eq(priceLists.isDefault, true)));
  if (id !== null) {
    await tx.update(priceLists).set({ isDefault: true, updatedAt: sql`now()` }).where(and(eq(priceLists.orgId, orgId), eq(priceLists.id, id)));
  }
}

/** T-649. The customer's own price list id: `null` = the customer has none, `undefined` = no such customer. */
export async function customerPriceListId(tx: Tx, orgId: string, customerId: string): Promise<string | null | undefined> {
  const [row] = (await tx.execute(sql`
    select price_list_id from customers where org_id = ${orgId} and id = ${customerId}
  `)) as unknown as { price_list_id: string | null }[];
  return row === undefined ? undefined : (row.price_list_id ?? null);
}

/**
 * The companies a customer may be linked to - the franchise link's picker (T-398 S7d, DEF-747).
 *
 * ⚠️ **Only companies that share a franchise agreement with the caller's organisation, and never this one.** Linking a customer to our own
 * organisation would derive as an inter-entity sale to ourselves: real revenue against no external party. The list comes from the
 * `linkable_counterparty_orgs()` definer (migration 0223), which reads the caller's organisation from the transaction itself; `orgId` is
 * kept so callers read the same as before.
 */
export async function otherOrgs(
  tx: Tx,
  _orgId: string,
): Promise<{ id: string; name: string; code: string }[]> {
  const rows = (await tx.execute(sql`
    select org_id, name, code from linkable_counterparty_orgs()
  `)) as unknown as Record<string, string>[];
  return rows.map((r) => ({ id: String(r.org_id), name: String(r.name), code: String(r.code) }));
}

/**
 * True when a franchise agreement joins `orgId` and `otherOrgId`, in either direction (T-398 S7d, DEF-747). A plain SELECT under the caller's
 * principal: the agreements' dual policy lets either side read the row. No row (or an organisation that does not exist) is simply false, so
 * the caller cannot tell the two apart.
 */
export async function hasFranchiseAgreementWith(tx: Tx, orgId: string, otherOrgId: string): Promise<boolean> {
  const rows = (await tx.execute(sql`
    select 1 as ok from franchise_agreements
    where (org_id = ${orgId} and franchisor_org_id = ${otherOrgId})
       or (org_id = ${otherOrgId} and franchisor_org_id = ${orgId})
    limit 1
  `)) as unknown as unknown[];
  return rows.length > 0;
}


/** T-398 S7c: set a customer's credit limit at onboarding. `creditLimit` is a `(14,2)` brand minted by `money()`; the ordinary credit screens own later changes. */
export async function setCreditLimit(tx: Tx, orgId: string, id: string, creditLimit: Money): Promise<void> {
  const updated = await tx
    .update(customers)
    .set({ creditLimit, updatedAt: sql`now()` })
    .where(and(eq(customers.id, id), eq(customers.orgId, orgId)))
    .returning({ id: customers.id });
  if (updated.length === 0) throw recordGone(`setCreditLimit: customer ${id} does not exist in org ${orgId}`, 'customer');
}

/** T-398 S7c: the item ids already quoted on a price list (the onboarding re-run adds only what is missing, so a quoted rate is never moved). */
export async function quotedItemIds(tx: Tx, priceListId: string): Promise<Set<string>> {
  const rows = (await tx.execute(sql`select item_id from price_list_items where price_list_id = ${priceListId}`)) as unknown as { item_id: string }[];
  return new Set(rows.map((r) => String(r.item_id)));
}
