/**
 * The only place SQL is written for remittance. T-143, bible rows 144–147 and **157**.
 *
 * ## ⭐ `endDayReports` is the point of this file
 *
 * > **Ian, 2026-08-27:** *"It must be END DAY REPORT, not sales report. The sales report is PART
 * > of that remittance / end-day report… the composition of all money movement of the day across
 * > transactions, on ERP."*
 *
 * So what a day is owed is **what the cashier's accounts took in that date**, read from the ledger —
 * not its remittable sales, and not a sum over document types. Row 145 said the same thing about
 * the total; row 157 says it per date. **They are one figure.**
 *
 * T-777 WO-32 (row 628): each cashier account stands alone. A day owes the sum of the accounts that
 * ended it up, less what posted handovers settled; a drawer below zero lowers no other account.
 *
 * ⛔ **No `expected` column exists, and none should.** A query that enumerated document types
 * would be wrong the day a new one appears — silently, and in the safe-looking direction. This one
 * asks the ledger what the cashier actually holds, so a document type nobody has invented yet is
 * already included.
 */
import { and, asc, desc, eq, sql, type SQL } from 'drizzle-orm';
import type { Tx } from '../client';
import { recordGone } from './record-gone';
import { refuse } from '../refusal';
import { moneyAccounts } from '../../schema/money-accounts';
import { custodianPositions } from './money-accounts';
import {
  remittanceAllocations,
  remittanceLines,
  remittanceVariances,
  remittances,
  type RemittanceAllocationSource,
  type VarianceStatus,
} from '../../schema/remittance';
import type { Money } from '@shareat/core/money';
import type { SafeInsert } from './numeric-input';

/**
 * ⭐ T-366 S2 / R3 — journal `source_type`s that are CUSTODY movements, not activity of a trading
 * day, and so never count toward what a day owes. ONE list, used by `endDayReports`,
 * `cashierMovementByAccount` and `findings.ts`'s cashier-movement read, so the copies cannot drift.
 *
 * - `transfer`: money moving between the business's own accounts.
 * - `remittance_variance`: a charged shortage / recognised overage posted AFTER the handover. Dated
 *   a trading day it would otherwise reduce what that day owes, and the next remittance would read
 *   as over by the same amount.
 * - `opening_balance`: what the store already held when the books opened, never a day's takings (DEF-1108). Its reversal keeps the type.
 */
// shortcut: a transfer between the cashier's own accounts stays outside a day, so moving wallet money into a drawer below zero leaves the wallet short of what that day owes.
export const CUSTODY_SOURCE_TYPES = ['transfer', 'remittance_variance', 'opening_balance'] as const;

/** `and je.source_type not in ('transfer', …)` — a fragment, never an interpolated string. */
export const notCustodySourceType = sql`je.source_type not in (${sql.join(
  CUSTODY_SOURCE_TYPES.map((t) => sql`${t}`),
  sql`, `,
)})`;

export interface EndDayReport {
  businessDate: string;
  /** ⭐ Everything the cashier touched that date, net. Sales, collections and returns in; expenses
   *  paid from the till, cash requests released and advances out. `due − shortfall`. */
  movement: string;
  /** Σ of the cashier accounts that ended the date above zero: what the date owes before handovers. */
  due: string;
  /** Σ of the accounts that ended the date below zero, as a positive figure. */
  shortfall: string;
  /** The accounts behind `shortfall`; `name` null is the drawer. */
  shortAccounts: { name: string | null; amount: string }[];
  /** Already settled by earlier batches — remittance is ADDITIVE (row 146). */
  allocated: string;
  /** `due − allocated`. What FIFO will try to cover. */
  owed: string;
  salesDayId: string | null;
  salesDayStatus: string | null;
  /** ⚠️ Only a VERIFIED day is remittable — an unverified one has no signed count behind it. */
  remittable: boolean;
}

/**
 * The `account_movement`, `settled_by_account`, `settled_totals`, and `cashier_movement` CTEs behind every
 * "what does a day owe" read: net per store, date and cashier account (the money account a line names, else the
 * store's active cashier account for the GL code), settled per account (DEF-1107), then rolled up per store and date.
 * Legacy allocations with `from_money_account_id IS NULL` stay pooled in `unscoped_allocated` and are never guessed.
 */
export const cashierDayCtes = (orgId: string, filter: SQL = sql``, settledFilter: SQL = sql``) => sql`
    account_movement as (
      select jl.store_id,
             je.entry_date,
             coalesce(ma.id::text, a.code) as account_key,
             coalesce(ma.id, fallback.id)  as account_id,
             max(a.code)                   as gl_code,
             max(ma.name)                  as wallet,
             sum(jl.debit - jl.credit)     as net
      from journal_lines jl
      join journal_entries je on je.id = jl.entry_id
      join accounts a        on a.id = jl.account_id
      -- The wallet a 1140 line names, when it names one.
      left join money_accounts ma
        on ma.id::text = jl.party_id and jl.party_type = 'money_account'
      -- Otherwise the store's cashier account for that party-free GL code (e.g. 1110 drawer).
      left join lateral (
        select fb.id
        from money_accounts fb
        where a.requires_party = false
          and fb.org_id = ${orgId}
          and fb.store_id = jl.store_id
          and fb.gl_account_code = a.code
          and fb.custodian = 'cashier'
          and fb.is_active = true
        order by fb.is_foundation desc, fb.created_at asc
        limit 1
      ) fallback on true
      -- Otherwise the custodian the cash code itself implies.
      left join (values ('1110','cashier'), ('1120','staff'), ('1130','office'))
        as ca(code, custodian) on ca.code = a.code
      where je.org_id = ${orgId}
        and je.status <> 'draft'
        and a.code ~ '^11[0-9]{2}$'
        and coalesce(ma.custodian, ca.custodian) = 'cashier'
        -- ⚠️ Custody movement, not a transaction of the day.
        and ${notCustodySourceType}
        ${filter}
      group by jl.store_id, je.entry_date, coalesce(ma.id::text, a.code), coalesce(ma.id, fallback.id)
    ),
    settled_by_account as (
      select r.store_id,
             ra.business_date,
             ra.from_money_account_id as account_id,
             sum(ra.amount)           as allocated
      from remittance_allocations ra
      join remittances r on r.id = ra.remittance_id
      where r.org_id = ${orgId}
        and r.status = 'posted'
        and ra.from_money_account_id is not null
        ${settledFilter}
      group by r.store_id, ra.business_date, ra.from_money_account_id
    ),
    settled_totals as (
      select r.store_id,
             ra.business_date,
             coalesce(sum(ra.amount), 0)                                          as allocated,
             coalesce(sum(ra.amount) filter (where ra.from_money_account_id is null), 0) as unscoped_allocated
      from remittance_allocations ra
      join remittances r on r.id = ra.remittance_id
      where r.org_id = ${orgId}
        and r.status = 'posted'
        ${settledFilter}
      group by r.store_id, ra.business_date
    ),
    cashier_movement as (
      select am.store_id,
             am.entry_date,
             sum(am.net)                                                                    as movement,
             sum(greatest(am.net, 0.00))                                                    as due,
             sum(greatest(-am.net, 0.00))                                                   as shortfall,
             sum(greatest(greatest(am.net, 0.00) - coalesce(sa.allocated, 0.00), 0.00))     as per_account_owed,
             coalesce(
               json_agg(json_build_object('name', am.wallet, 'amount', (-am.net)::text) order by am.wallet nulls first) filter (where am.net < 0),
               '[]'
             )                                                                              as short_accounts
      from account_movement am
      left join settled_by_account sa
        on sa.store_id = am.store_id
       and sa.business_date = am.entry_date
       and sa.account_id = am.account_id
      group by am.store_id, am.entry_date
    )`;

const toEndDayReport = (r: Record<string, unknown>): EndDayReport => ({
  businessDate: String(r.business_date ?? r.businessDate),
  movement: String(r.movement),
  due: String(r.due),
  shortfall: String(r.shortfall),
  shortAccounts: (r.short_accounts ?? r.shortAccounts) as EndDayReport['shortAccounts'],
  allocated: String(r.allocated),
  owed: String(r.owed),
  salesDayId: (r.sales_day_id ?? r.salesDayId ?? null) as string | null,
  salesDayStatus: (r.sales_day_status ?? r.salesDayStatus ?? null) as string | null,
  remittable: Boolean(r.remittable),
});

/**
 * Every date with cashier movement for one store, oldest first.
 *
 * ⚠️ **Transfers are excluded, in BOTH directions, and that is a scoping decision worth naming.**
 * A transfer moves money between the business's own accounts — it is custody, not a transaction of
 * the day. Including them would make the remittance itself reduce the very day it settles, and
 * would sweep an office→cashier float back to the office as if it were takings.
 *
 * ⛔ Whether a standing float should be *excluded from remittance permanently* is T-136 §2's
 * imprest question, and its research pass is still owed. This does not pre-empt it: it only keeps
 * transfers out of the day's takings, which is true regardless of how the float is modelled.
 */
export async function endDayReports(
  tx: Tx,
  orgId: string,
  input: { storeId: string; upTo: string },
): Promise<EndDayReport[]> {
  const rows = await tx.execute(sql`
    with ${cashierDayCtes(
      orgId,
      sql`and jl.store_id = ${input.storeId} and je.entry_date <= ${input.upTo}`,
      sql`and r.store_id = ${input.storeId} and ra.business_date <= ${input.upTo}`,
    )}
    select m.entry_date::text                                              as business_date,
           m.movement::text                                                as movement,
           m.due::text                                                     as due,
           m.shortfall::text                                               as shortfall,
           m.short_accounts,
           coalesce(s.allocated, 0)::text                                  as allocated,
           (m.per_account_owed - coalesce(s.unscoped_allocated, 0))::text  as owed,
           sd.id::text                                                     as sales_day_id,
           sd.status                                                       as sales_day_status,
           (sd.status = 'verified')                                        as remittable
    from cashier_movement m
    left join settled_totals s on s.store_id = m.store_id and s.business_date = m.entry_date
    left join sales_days sd
      on sd.org_id = ${orgId} and sd.store_id = ${input.storeId}
     and sd.business_date = m.entry_date and sd.status <> 'voided'
    where m.due <> 0 or m.movement <> 0 or coalesce(s.allocated, 0)::numeric <> 0
    order by m.entry_date asc
  `);

  return (rows as unknown as Record<string, unknown>[]).map(toEndDayReport);
}

export interface EndDayAccountOwed {
  businessDate: string;
  accountId: string | null;
  glCode: string;
  movement: string;
  due: string;
  allocated: string;
  owed: string;
  /** Legacy NULL-account allocations on this date (shared across accounts; never guessed). */
  unscopedAllocated: string;
  /** Number of distinct cashier accounts with positive `due` on this date. */
  positiveAccountCount: number;
  salesDayId: string | null;
  salesDayStatus: string | null;
  remittable: boolean;
}

/**
 * DEF-1107 / DEF-1106: per-account breakdown of each date's cashier movement, settlement, and owed
 * balance, using the exact same `cashierDayCtes` as `endDayReports`.
 */
export async function endDayAccountOwed(
  tx: Tx,
  orgId: string,
  input: { storeId: string; upTo: string },
): Promise<EndDayAccountOwed[]> {
  const rows = await tx.execute(sql`
    with ${cashierDayCtes(
      orgId,
      sql`and jl.store_id = ${input.storeId} and je.entry_date <= ${input.upTo}`,
      sql`and r.store_id = ${input.storeId} and ra.business_date <= ${input.upTo}`,
    )}
    select am.entry_date::text                                                   as business_date,
           am.account_id::text                                                   as account_id,
           am.gl_code                                                            as gl_code,
           am.net::text                                                          as movement,
           greatest(am.net, 0.00)::text                                          as due,
           coalesce(sa.allocated, 0.00)::text                                    as allocated,
           greatest(greatest(am.net, 0.00) - coalesce(sa.allocated, 0.00), 0.00)::text as owed,
           coalesce(st.unscoped_allocated, 0.00)::text                           as unscoped_allocated,
           (count(*) filter (where am.net > 0) over (partition by am.entry_date))::int as positive_account_count,
           sd.id::text                                                           as sales_day_id,
           sd.status                                                             as sales_day_status,
           (sd.status = 'verified')                                              as remittable
    from account_movement am
    left join settled_by_account sa
      on sa.store_id = am.store_id and sa.business_date = am.entry_date and sa.account_id = am.account_id
    left join settled_totals st
      on st.store_id = am.store_id and st.business_date = am.entry_date
    left join sales_days sd
      on sd.org_id = ${orgId} and sd.store_id = ${input.storeId}
     and sd.business_date = am.entry_date and sd.status <> 'voided'
    order by am.entry_date asc, am.account_key asc
  `);

  return (rows as unknown as Record<string, unknown>[]).map((r) => ({
    businessDate: String(r.business_date),
    accountId: (r.account_id ?? null) as string | null,
    glCode: String(r.gl_code),
    movement: String(r.movement),
    due: String(r.due),
    allocated: String(r.allocated),
    owed: String(r.owed),
    unscopedAllocated: String(r.unscoped_allocated),
    positiveAccountCount: Number(r.positive_account_count ?? 0),
    salesDayId: (r.sales_day_id ?? null) as string | null,
    salesDayStatus: (r.sales_day_status ?? null) as string | null,
    remittable: Boolean(r.remittable),
  }));
}

/**
 * ⭐ T-692: `endDayReports` for SEVERAL stores in ONE query (the dashboard's remittance tile held one call per store). Same movement CTEs, same custody exclusion, same verified-only rule,
 * each grouped by store as well as by date; a test pins that every store's rows equal what `endDayReports` returns for it alone. Oldest date first within a store.
 */
export async function endDayReportsForStores(
  tx: Tx,
  orgId: string,
  input: { storeIds: readonly string[]; upTo: string },
): Promise<Array<EndDayReport & { storeId: string }>> {
  if (input.storeIds.length === 0) return [];
  const stores = sql.join(input.storeIds.map((s) => sql`${s}`), sql`, `);
  const rows = await tx.execute(sql`
    with ${cashierDayCtes(
      orgId,
      sql`and jl.store_id in (${stores}) and je.entry_date <= ${input.upTo}`,
      sql`and r.store_id in (${stores}) and ra.business_date <= ${input.upTo}`,
    )}
    select m.store_id::text                                                as store_id,
           m.entry_date::text                                              as business_date,
           m.movement::text                                                as movement,
           m.due::text                                                     as due,
           m.shortfall::text                                               as shortfall,
           m.short_accounts,
           coalesce(s.allocated, 0)::text                                  as allocated,
           (m.per_account_owed - coalesce(s.unscoped_allocated, 0))::text  as owed,
           sd.id::text                                                     as sales_day_id,
           sd.status                                                       as sales_day_status,
           (sd.status = 'verified')                                        as remittable
    from cashier_movement m
    left join settled_totals s on s.store_id = m.store_id and s.business_date = m.entry_date
    left join sales_days sd
      on sd.org_id = ${orgId} and sd.store_id = m.store_id
     and sd.business_date = m.entry_date and sd.status <> 'voided'
    where m.due <> 0 or m.movement <> 0 or coalesce(s.allocated, 0)::numeric <> 0
    order by m.store_id::text asc, m.entry_date asc
  `);
  return (rows as unknown as Record<string, unknown>[]).map((r) => ({
    storeId: String(r.store_id ?? r.storeId),
    ...toEndDayReport(r),
  }));
}

// -------------------------------------------------------------------------------------
// T-316 S2 — the till floor position
// -------------------------------------------------------------------------------------

export interface TillFloorPosition {
  /** The store's `money_accounts.float_target` (at most one, `one_float_per_store`), or null. */
  floatTarget: string | null;
  /** Σ cashier-custody positions at the store as at `upTo` (all cashier accounts, pooled). */
  cashierBalance: string;
  /** `cashierBalance − onLoanMovement − closedOwed`: the float as the books hold it. Ordinary
   *  trading cannot move it. */
  floatPosition: string;
}

const cents = (v: string): bigint => {
  const m = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(v.trim());
  if (!m) throw refuse(`tillFloorPosition: "${v}" is not a 2dp decimal`, 'The till float position could not be read from the books.');
  const n = BigInt(m[2]!) * 100n + BigInt((m[3] ?? '').padEnd(2, '0') || '0');
  return m[1] ? -n : n;
};
const fromCents = (n: bigint): string => {
  const neg = n < 0n;
  const a = neg ? -n : n;
  return `${neg ? '-' : ''}${a / 100n}.${String(a % 100n).padStart(2, '0')}`;
};

/**
 * ⭐ T-316 §2.1 — where the till float stands, pooled across the store's cashier accounts. It calls
 * `endDayReports` and `custodianPositions`; it never re-derives either.
 *
 * Open rows count their net `movement`; closed rows their `owed`, so a drawer below zero shows as short until topped up.
 * on-loan row: sales day open/submitted, or (✎R-2) no sales day AND the date is after the store's
 * latest verified date (no verified day ⇒ every day-less date). Its spend is float on loan, repaid
 * by that day's sales at verify. closed row: every other row; `closedOwed` is Σ max(owed, 0) (a
 * closed negative day is never repaid by FIFO, so its deficit is a real shortfall).
 * ✎S-1: no `unverifiedNetCash`, and no `sales_days` figure enters the result.
 */
export async function tillFloorPosition(
  tx: Tx,
  orgId: string,
  input: { storeId: string; upTo: string },
): Promise<TillFloorPosition> {
  const [target] = await tx
    .select({ floatTarget: moneyAccounts.floatTarget })
    .from(moneyAccounts)
    .where(
      and(
        eq(moneyAccounts.orgId, orgId),
        eq(moneyAccounts.storeId, input.storeId),
        sql`${moneyAccounts.floatTarget} is not null`,
        eq(moneyAccounts.isActive, true),
      ),
    )
    .limit(1);

  const positions = await custodianPositions(tx, orgId, { asOf: input.upTo, storeId: input.storeId });
  // DEF-1106: float_target sits on the cashier cash drawer (1110) only; wallets (1140) never enter the float position.
  const drawerBalance = positions
    .filter((p) => p.custodian === 'cashier' && p.glAccountCode === '1110')
    .reduce((sum, p) => sum + cents(p.balance), 0n);

  const accountRows = await endDayAccountOwed(tx, orgId, input);
  let latestVerified: string | null = null;
  for (const r of accountRows) {
    if (r.salesDayStatus === 'verified' && (latestVerified === null || r.businessDate > latestVerified)) {
      latestVerified = r.businessDate;
    }
  }
  let onLoan = 0n;
  let closedOwed = 0n;
  for (const r of accountRows) {
    if (r.glCode !== '1110') continue;
    const isOnLoan =
      r.salesDayStatus === 'open' ||
      r.salesDayStatus === 'submitted' ||
      (r.salesDayId === null && (latestVerified === null || r.businessDate > latestVerified));
    if (isOnLoan) onLoan += cents(r.movement);
    else {
      let owed = cents(r.owed);
      // On a drawer-only day, legacy NULL-account allocations clearly settled the drawer.
      if (r.positiveAccountCount <= 1) owed -= cents(r.unscopedAllocated);
      if (owed > 0n) closedOwed += owed;
    }
  }

  return {
    floatTarget: target?.floatTarget ?? null,
    cashierBalance: fromCents(drawerBalance),
    floatPosition: fromCents(drawerBalance - onLoan - closedOwed),
  };
}

/**
 * What each cashier money account took in over the given (settleable) dates. T-324 §3.4.
 * WO-32: floored at zero per account PER DATE before the dates are summed, so one date's shortfall never lowers another's cash.
 *
 * Reuses `endDayReports`'s own resolution: a `party_type = 'money_account'` line names its
 * account directly (`ma.id` — how a 1140 wallet leg identifies itself, `sales-days/routing.ts
 * :265,284`); otherwise the account is the store's own cashier account whose `gl_account_code`
 * matches the line's GL code (how a 1110 till leg resolves, with no party on it at all).
 *
 * ⛔ **Both the ambiguity guard below AND the fallback join key on `accounts.requires_party`, not
 * on a GL code list.** `journal_lines_check_party_requirement` (migration 0007, still the only
 * trigger on `journal_lines` for this) rejects, on every insert and update, in BOTH directions: a
 * party on a line whose account has `requires_party = false`, and a MISSING party on one whose
 * account has `requires_party = true`. The seed (`db/seed/chart-of-accounts.ts`) never flips 1110
 * (cash — one till per store, `money-accounts/index.ts:88-102` refuses a second) and always sets
 * `requires_party = true` on 1140 (e-wallets — `money-accounts/index.ts:55-65,92`: `glCodeFor`
 * sends every non-cash instrument there, with NO limit on how many, because each wallet
 * self-identifies via its own line's `party_id`). So a party-bearing code can never reach the
 * fallback (its lines always carry a party) and a party-forbidden code can never NOT reach it (its
 * lines never do) — the two paths cannot overlap on any row, for any code, without a database
 * constraint being violated first. Keying on the column rather than a literal '1110'/'1140' list
 * means a tenth code needs nothing added here.
 *
 * ⚠️ Two edges this does not (and need not) close: (1) the trigger only checks that A party is
 * present, not that it is `party_type = 'money_account'` — a 1140 line mistyped as
 * `party_type='supplier'` satisfies the trigger, fails the `ma` join below, and drops out of
 * `resolved` entirely. Not a cap hole: `endDayReports` has the identical blind spot (its own `ma`
 * join is the same shape), so such a line is absent from both `owed` and `movement` alike, and
 * check 1 stays exactly as consistent with check 2 as it already was. (2) `party_id` carries no FK
 * (`schema/journal.ts:47`, deliberate — see migration 0007's own header), so a `party_id` pointing
 * at a deleted account drops the line the same way, on both sides, for the same reason.
 */
export async function cashierMovementByAccount(
  tx: Tx,
  orgId: string,
  storeId: string,
  dates: string[],
): Promise<Map<string, string>> {
  if (dates.length === 0) return new Map();

  // ⚠️ Read as snake_case (`gl_account_code`, `requires_party`), unhedged — no `?? camelCase`
  // fallback like `:231` below or `endDayReports` use. Proven for this exact path by the
  // integration suite rather than assumed: if the driver ever returned camelCase here, every
  // `acct.gl_account_code` read would be `undefined`, every account would collapse into one
  // `undefined` group, `requires_party` would be `undefined` so `!undefined` is `true`, and the
  // ambiguity guard below would fire for ANY store with two active cashier accounts — which
  // `fixtureWithWallet` in `remittance.test.ts` already is. The suite would fail loudly; it
  // passes. The `??` hedges elsewhere in this file are unexplained by the same standard and are
  // filed as DEF-377, not made obsolete by this proof — do not copy this unhedged shape onto them.
  const cashierAccounts = (await tx.execute(sql`
    select ma.id, ma.gl_account_code, ma.name, a.requires_party
    from money_accounts ma
    join accounts a on a.org_id = ma.org_id and a.code = ma.gl_account_code
    where ma.org_id = ${orgId} and ma.store_id = ${storeId} and ma.custodian = 'cashier' and ma.is_active
  `)) as unknown as { id: string; gl_account_code: string; name: string; requires_party: boolean }[];

  const byCode = new Map<string, typeof cashierAccounts>();
  for (const acct of cashierAccounts) {
    const list = byCode.get(acct.gl_account_code) ?? [];
    list.push(acct);
    byCode.set(acct.gl_account_code, list);
  }
  for (const [code, accts] of byCode) {
    // Only a party-FORBIDDEN code is ever resolved through the fallback (see the doc comment
    // above) — a party-bearing code such as 1140 is designed to carry many active cashier
    // accounts, each unambiguous by construction, and must never refuse here.
    //
    // ⚠️ `accts[0]!` — `accts` is non-empty by construction (every `byCode` value starts `?? []`
    // and is pushed to immediately, never stored empty), and `requires_party` is constant across
    // the group because `accounts` is unique on (org_id, code) (`schema/accounts.ts:62`,
    // `accounts_org_id_code_unique`) — one code can never resolve to two `accounts` rows with
    // different flags. Without that constraint a chart-of-accounts duplicate alone could inflate
    // `accts.length` and reintroduce this function's outage in a new shape: a false ambiguity
    // refusal driven by the chart rather than by money accounts.
    if (!accts[0]!.requires_party && accts.length > 1) {
      throw new Error(
        `cashierMovementByAccount: GL account ${code} accepts no party on its own lines, and ` +
          `${accts.length} active cashier accounts share it for this store — ` +
          `${accts.map((a) => `"${a.name}"`).join(', ')}. A line on it cannot say which one moved; ` +
          `deactivate whichever of these is not really in use.`,
      );
    }
  }

  const dateList = sql.join(dates.map((d) => sql`${d}::date`), sql`, `);

  const rows = await tx.execute(sql`
    with cashier_accounts as (
      select ma.id, ma.gl_account_code, ma.name
      from money_accounts ma
      join accounts a on a.org_id = ma.org_id and a.code = ma.gl_account_code
      where ma.org_id = ${orgId} and ma.store_id = ${storeId} and ma.custodian = 'cashier'
        and ma.is_active and a.requires_party = false
    ),
    resolved as (
      select
        case when jl.party_type = 'money_account' then ma.id else fallback.id end as account_id,
        je.entry_date,
        (jl.debit - jl.credit) as delta
      from journal_lines jl
      join journal_entries je on je.id = jl.entry_id
      join accounts a         on a.id = jl.account_id
      -- The wallet a 1140 line names, when it names one — regardless of ITS custodian; the
      -- filter below decides whether the line counts, this join only resolves identity.
      left join money_accounts ma
        on ma.id::text = jl.party_id and jl.party_type = 'money_account'
      -- Whether the fallback GL code is a cashier code at all (endDayReports's own static map).
      left join (values ('1110','cashier'), ('1120','staff'), ('1130','office')) as ca(code, custodian)
        on ca.code = a.code
      -- The store's own cashier account for that code, when the line names no party at all.
      -- cashier_accounts is already restricted to requires_party = false codes (see the CTE
      -- above), so this can only match a line the party-requirement trigger guarantees has no
      -- party — never a 1140 line, so a store's second wallet can never fan one journal line into
      -- two rows here.
      left join cashier_accounts fallback on fallback.gl_account_code = a.code
      where je.org_id = ${orgId}
        and je.status <> 'draft'
        and jl.store_id = ${storeId}
        and a.code ~ '^11[0-9]{2}$'
        and ${notCustodySourceType}
        and je.entry_date in (${dateList})
        and coalesce(ma.custodian, ca.custodian) = 'cashier'
    )
    select account_id, coalesce(sum(greatest(day_net, 0.00)), 0)::text as movement
    from (
      select account_id, entry_date, sum(delta) as day_net
      from resolved
      where account_id is not null
      group by account_id, entry_date
    ) per_date
    group by account_id
  `);

  const movementByAccount = new Map<string, string>();
  for (const row of rows as unknown as Record<string, unknown>[]) {
    movementByAccount.set(String(row.account_id ?? row.accountId), String(row.movement));
  }
  return movementByAccount;
}

// -------------------------------------------------------------------------------------
// Writes
// -------------------------------------------------------------------------------------

export interface InsertRemittanceInput {
  orgId: string;
  storeId: string;
  remittedOn: string;
  reference: string | null;
  notes: string | null;
  acceptedBy: string | null;
  createdBy: string;
}

export async function insertRemittance(
  tx: Tx,
  input: InsertRemittanceInput,
): Promise<{ id: string }> {
  const [row] = await tx.insert(remittances).values(input).returning({ id: remittances.id });
  return row!;
}

export async function insertLine(
  tx: Tx,
  input: Pick<
    SafeInsert<typeof remittanceLines>,
    'remittanceId' | 'fromMoneyAccountId' | 'toMoneyAccountId' | 'moneyTransferId'
  > & {
    amount: Money;
    /** ⭐ T-324 §3.5. NULL = never asked; '0.00' = "I declare no overage" — a real answer, not
     *  the same as absence (`packages/core/src/money.ts:15-16`). T-371: a branded `Decimal`. */
    declaredOverage: Money | null;
  },
): Promise<void> {
  await tx.insert(remittanceLines).values(input);
}

export async function insertAllocation(
  tx: Tx,
  input: Pick<SafeInsert<typeof remittanceAllocations>, 'remittanceId' | 'businessDate'> & {
    amount: Money;
    salesDayId: string | null;
    /** Defaults to 'cash'. 'charge' = a shortage charged to a person (T-366 S2). */
    source?: RemittanceAllocationSource;
    /** DEF-1107: which money account this allocation settled (null only for legacy rows). */
    fromMoneyAccountId?: string | null;
  },
): Promise<void> {
  await tx.insert(remittanceAllocations).values(input);
}

export async function insertVariance(
  tx: Tx,
  input: Pick<SafeInsert<typeof remittanceVariances>, 'orgId' | 'remittanceId' | 'businessDate'> & {
    amount: Money;
    salesDayId: string | null;
  },
): Promise<{ id: string }> {
  const [row] = await tx
    .insert(remittanceVariances)
    .values(input)
    .returning({ id: remittanceVariances.id });
  return row!;
}

export async function getById(tx: Tx, orgId: string, id: string) {
  const [row] = await tx
    .select()
    .from(remittances)
    .where(and(eq(remittances.id, id), eq(remittances.orgId, orgId)))
    .limit(1);
  return row;
}

export async function linesFor(tx: Tx, remittanceId: string) {
  return tx
    .select()
    .from(remittanceLines)
    .where(eq(remittanceLines.remittanceId, remittanceId))
    .orderBy(asc(remittanceLines.id));
}

export async function allocationsFor(tx: Tx, remittanceId: string) {
  return tx
    .select({
      id: remittanceAllocations.id,
      remittanceId: remittanceAllocations.remittanceId,
      businessDate: remittanceAllocations.businessDate,
      salesDayId: remittanceAllocations.salesDayId,
      amount: remittanceAllocations.amount,
      source: remittanceAllocations.source,
      fromMoneyAccountId: remittanceAllocations.fromMoneyAccountId,
    })
    .from(remittanceAllocations)
    .where(eq(remittanceAllocations.remittanceId, remittanceId))
    .orderBy(asc(remittanceAllocations.businessDate), asc(remittanceAllocations.source), asc(remittanceAllocations.fromMoneyAccountId));
}

/**
 * The distinct cashier accounts a remittance handed over from, with names — T-366 S2 / R5. A charge
 * credits one of these; the caller names it when there is more than one.
 */
export async function fromAccountsFor(
  tx: Tx,
  remittanceId: string,
): Promise<{ id: string; name: string; glAccountCode: string }[]> {
  return tx
    .selectDistinct({
      id: moneyAccounts.id,
      name: moneyAccounts.name,
      glAccountCode: moneyAccounts.glAccountCode,
    })
    .from(remittanceLines)
    .innerJoin(moneyAccounts, eq(moneyAccounts.id, remittanceLines.fromMoneyAccountId))
    .where(eq(remittanceLines.remittanceId, remittanceId))
    .orderBy(asc(moneyAccounts.name));
}

export async function listRemittances(tx: Tx, orgId: string, storeId?: string) {
  const conditions = [eq(remittances.orgId, orgId)];
  if (storeId) conditions.push(eq(remittances.storeId, storeId));
  return tx
    .select()
    .from(remittances)
    .where(and(...conditions))
    .orderBy(desc(remittances.remittedOn))
    .limit(100);
}

export async function markReversed(
  tx: Tx,
  orgId: string,
  id: string,
  input: { reversedOn: string; reverseReason: string },
): Promise<void> {
  const updated = await tx
    .update(remittances)
    .set({ status: 'reversed', ...input })
    .where(
      and(eq(remittances.id, id), eq(remittances.orgId, orgId), eq(remittances.status, 'posted')),
    )
    .returning({ id: remittances.id });
  if (updated.length === 0) {
    throw recordGone(`markReversed: remittance ${id} does not exist in org ${orgId}, or is already reversed`, 'remittance');
  }
}

/**
 * T-373 R6 / DEF-547: "open" is DERIVED — the variance is `open` AND its remittance is still
 * `posted`. A reversal is terminal, so a variance on a reversed handover can never be open again;
 * no status is rewritten (the reversal's own rule: derived rather than repaired).
 */
const liveOpenVariance = () => and(eq(remittanceVariances.status, 'open'), eq(remittances.status, 'posted'));

/**
 * ⭐ Open variances — the list that must not hide (Ian, row 147). Optionally scoped to one store
 * (T-366 S3 audit finding 5 — the page follows its own store selector, like every other list on
 * it), joined against `remittances` for `storeId` — the variance row itself carries none.
 */
export async function listVariances(tx: Tx, orgId: string, status?: VarianceStatus, storeId?: string) {
  // T-366 S3 audit round 3 finding 2 — `remittances.orgId` too. RLS covers the app role, but a
  // script or owner connection (which bypasses RLS) would otherwise join across orgs through a
  // malformed or hand-inserted row.
  const conditions = [eq(remittanceVariances.orgId, orgId), eq(remittances.orgId, orgId)];
  if (status === 'open') conditions.push(liveOpenVariance()!);
  else if (status) conditions.push(eq(remittanceVariances.status, status));
  if (storeId) conditions.push(eq(remittances.storeId, storeId));
  return tx
    .select({
      id: remittanceVariances.id,
      orgId: remittanceVariances.orgId,
      remittanceId: remittanceVariances.remittanceId,
      businessDate: remittanceVariances.businessDate,
      salesDayId: remittanceVariances.salesDayId,
      amount: remittanceVariances.amount,
      status: remittanceVariances.status,
      chargedToPersonId: remittanceVariances.chargedToPersonId,
      reason: remittanceVariances.reason,
      resolvedBy: remittanceVariances.resolvedBy,
      resolvedOn: remittanceVariances.resolvedOn,
      journalEntryId: remittanceVariances.journalEntryId,
      createdAt: remittanceVariances.createdAt,
      storeId: remittances.storeId,
    })
    .from(remittanceVariances)
    .innerJoin(remittances, eq(remittances.id, remittanceVariances.remittanceId))
    .where(and(...conditions))
    .orderBy(desc(remittanceVariances.businessDate));
}

/**
 * The ORG-WIDE open-variance count, regardless of store. T-366 S3 audit round 3 finding 1 (bible
 * row 147 — "flagged means COUNTED … visible without being seen"): `listVariances` above is
 * store-scoped so the page's rows and controls stay honest about what the viewer can act on, but
 * a variance at another store must still be COUNTED somewhere, or it is exactly the v1 hiding row
 * 147 forbids. Cheap: one `count(*)`, no rows fetched.
 */
export async function countOpenVariances(tx: Tx, orgId: string): Promise<number> {
  const [row] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(remittanceVariances)
    .innerJoin(remittances, eq(remittances.id, remittanceVariances.remittanceId))
    .where(
      and(eq(remittanceVariances.orgId, orgId), eq(remittances.orgId, orgId), liveOpenVariance()),
    );
  return row?.n ?? 0;
}

/**
 * A variance with the store it belongs to.
 *
 * ⚠️ The store comes from the REMITTANCE, not from the variance — `accept_remittance` is
 * store-scoped, and a variance with no store to check would either be ungated or would need a
 * store column that could disagree with its parent.
 */
export async function getVarianceWithStore(
  tx: Tx,
  orgId: string,
  id: string,
): Promise<
  | {
      id: string;
      storeId: string;
      status: VarianceStatus;
      remittanceId: string;
      amount: string;
      businessDate: string;
      journalEntryId: string | null;
      remittanceStatus: 'posted' | 'reversed';
      remittedOn: string;
    }
  | undefined
> {
  const [row] = await tx
    .select({
      id: remittanceVariances.id,
      storeId: remittances.storeId,
      status: remittanceVariances.status,
      remittanceId: remittanceVariances.remittanceId,
      amount: remittanceVariances.amount,
      businessDate: remittanceVariances.businessDate,
      journalEntryId: remittanceVariances.journalEntryId,
      remittanceStatus: remittances.status,
      remittedOn: remittances.remittedOn,
    })
    .from(remittanceVariances)
    .innerJoin(remittances, eq(remittances.id, remittanceVariances.remittanceId))
    .where(
      and(
        eq(remittanceVariances.id, id),
        eq(remittanceVariances.orgId, orgId),
        // T-366 S3 audit round 3 finding 2 — same reasoning as `listVariances` above.
        eq(remittances.orgId, orgId),
      ),
    )
    .limit(1);
  return row;
}

/** The remittance's variance row, if it has one — `reverseRemittance` reads it AFTER the lock. */
export async function varianceForRemittance(
  tx: Tx,
  remittanceId: string,
): Promise<{ id: string; status: VarianceStatus; journalEntryId: string | null } | undefined> {
  const [row] = await tx
    .select({
      id: remittanceVariances.id,
      status: remittanceVariances.status,
      journalEntryId: remittanceVariances.journalEntryId,
    })
    .from(remittanceVariances)
    .where(eq(remittanceVariances.remittanceId, remittanceId))
    .limit(1);
  return row;
}

export async function resolveVariance(
  tx: Tx,
  orgId: string,
  id: string,
  input: {
    status: 'charged' | 'written_off' | 'income';
    chargedToPersonId: string | null;
    reason: string | null;
    resolvedBy: string;
    resolvedOn: string;
    /** T-366 S2: the entry this resolution posted. */
    journalEntryId?: string | null;
  },
): Promise<void> {
  const updated = await tx
    .update(remittanceVariances)
    .set(input)
    .where(
      and(
        eq(remittanceVariances.id, id),
        eq(remittanceVariances.orgId, orgId),
        eq(remittanceVariances.status, 'open'),
      ),
    )
    .returning({ id: remittanceVariances.id });
  if (updated.length === 0) {
    throw recordGone(`resolveVariance: variance ${id} does not exist in org ${orgId}, or is not open`, 'remittance variance', 'open');
  }
}
