/**
 * The only place SQL is written for the daily review. T-717 S1 (docs/tasks/717-daily-ai-review.md).
 *
 * Same family as the findings watchdog (`findings.ts`, `expense-alerts.ts`): every detector is a QUESTION asked of the books for ONE business day and returns
 * what deserves a human look. Nothing here posts, changes, approves or voids anything. The five rules of slice 1:
 *
 *   1 `daily_override`               an action recorded as going past a limit or a lock, with who and the reason
 *   2 `daily_self_approval`          the same person requested and approved/verified the same record
 *   3 `daily_manual_platform_close`  a platform wastage closed `platform_paid` by a person, not by a settlement
 *   4 `daily_big_wastage`            a wastage above the store's own median of the last 60 days, times N (a business rule)
 *   5 `daily_big_expense`            an expense far above its usual (the T-639 thresholds)
 * and the five of slice 2:
 *   6 `daily_cash_difference`        a till close count or a remittance short / over beyond the tolerance (a business rule)
 *   7 `daily_refund_void`            a cashier's refunds + voids above a count or an amount per day (two business rules)
 *   8 `daily_late_edit`              a record of an EARLIER day edited or voided on this day
 *   9 `daily_missing`                expected for the day but absent: sales day, POS import, time-out, a payout with no match
 *  10 `daily_advance`                a salary advance above the person's usual, or to someone overdue (two business rules)
 *
 * ## The day
 * `day` is a Manila business date (`YYYY-MM-DD`). A timestamp belongs to that day when it falls from that Manila midnight up to the next one: a RANGE on the raw column, so an index can be used. The caller names the day; no
 * detector reads "today" itself (the single-clock rule of `sql-time.ts`).
 *
 * ## Money
 * Amounts are numeric strings from the database; the 'N times the median' arithmetic runs in `@shareat/core/money` (scaled bigint, a multiplier as hundredths),
 * so there is no float anywhere in the maths.
 */
import { and, eq, sql, type SQL } from 'drizzle-orm';
import type { Tx } from '../client';
import { dailyReviews, type DailyReviewHit } from '../../schema/daily-reviews';
import { compare, formatMoney, money, multiplyByFraction, subtract, type Money } from '@shareat/core/money';
import { mediumBusinessDate, parseBusinessDate } from '@shareat/core/datetime';
import { OPERATING, OUTLIER_DAYS, OUTLIER_MIN_HISTORY, isOutlier, medianMoney, outlierLimit, type ThresholdsFor } from './expense-alerts';

export type { DailyReviewHit };

/** Every ERP screen a hit's record opens on (`ROUTE_CAPABILITY` keys): the page asks which stores the viewer may open each one at. */
export const DAILY_RECORD_ROUTES = ['/salary-advances', '/customers', '/attendance', '/sales-days', '/reports/journal-lines', '/expenses', '/cash-requests', '/wastage', '/till', '/remittance', '/pos/receipts', '/channel-settlements', '/channel-settlements/review', '/ap/suppliers'] as const;

/** The wastage look-back for "the store's own usual". */
export const BIG_WASTAGE_DAYS = 60;

export const DAILY_KINDS = [
  'daily_override',
  'daily_self_approval',
  'daily_manual_platform_close',
  'daily_big_wastage',
  'daily_big_expense',
  'daily_cash_difference',
  'daily_refund_void',
  'daily_late_edit',
  'daily_missing',
  'daily_advance',
  'daily_new_customer',
  'daily_new_supplier',
] as const;
export type DailyKind = (typeof DAILY_KINDS)[number];

const peso = (m: Money): string => formatMoney(m);
const humanDay = (businessDate: string): string => mediumBusinessDate(parseBusinessDate(businessDate));
/**
 * ⭐ The day filter is a RANGE on the raw timestamptz column, never `(col at time zone ...)::date = day`: a function wrapped round the column defeats its index (audit S1 finding 2).
 * `day` is a Manila calendar date; the day runs from its Manila midnight up to, not including, the next one. A `date`-typed business_day column is compared plainly.
 */
const startOf = (day: string) => sql`((${day}::date)::timestamp at time zone 'Asia/Manila')`;
const inDay = (col: SQL, day: string) => sql`(${col} >= ${startOf(day)} and ${col} < ((${day}::date + 1)::timestamp at time zone 'Asia/Manila'))`;

type Row = Record<string, string | null | undefined>;
const rowsOf = (r: unknown): Row[] => r as Row[];

function clip(text: string | null | undefined, max = 120): string {
  const t = (text ?? '').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

// ---------------------------------------------------------------------------------------------
// Rule 1 - overrides
// ---------------------------------------------------------------------------------------------

/**
 * The audit actions the codebase writes when somebody goes past a limit or a rule with a reason. Each is recorded by the screen that allowed it:
 *   salary_advance.override   an advance over the per-advance/outstanding limit (T-678)
 *   credit_limit.overridden   a charge let through over the customer's credit limit (T-433)
 *   leave.paid_override       paid leave granted past the entitlement (T-436)
 *   pos.manager_override      a manager's PIN override at the POS (T-402; reserved until POS v2 writes it, so it simply never fires today)
 * plus the `period_overrides` table (below): a journal entry posted into a CLOSED period by `override_period_lock`.
 */
const OVERRIDE_ACTIONS = ['salary_advance.override', 'credit_limit.overridden', 'leave.paid_override', 'pos.manager_override'] as const;

const OVERRIDE_META: Record<(typeof OVERRIDE_ACTIONS)[number], { route: string; href: (entityId: string) => string; what: string }> = {
  'salary_advance.override': { route: '/salary-advances', href: () => '/salary-advances', what: 'let a salary advance go past the store limit' },
  'credit_limit.overridden': { route: '/customers', href: () => '/customers', what: 'let a charge go past the customer’s credit limit' },
  'leave.paid_override': { route: '/attendance', href: () => '/attendance/leave', what: 'granted paid leave past the entitlement' },
  'pos.manager_override': { route: '/sales-days', href: () => '/sales-days', what: 'overrode a POS limit' },
};

export async function overrideHits(tx: Tx, orgId: string, day: string): Promise<DailyReviewHit[]> {
  const out: DailyReviewHit[] = [];
  const rows = rowsOf(
    await tx.execute(sql`
      select a.id::text as id, a.action, a.entity_id::text as entity_id, a.store_id::text as store_id, s.name as store_name,
             p.display_name as who, a.after->>'reason' as reason, a.after->>'amount' as amount, a.after->>'owed' as owed, a.after->>'limit' as lim, a.after->>'after' as after_bal
        from audit_log a
        left join stores s on s.id = a.store_id
        left join persons p on p.id = a.actor_person_id
       where a.org_id = ${orgId}
         and a.action in (${sql.join(OVERRIDE_ACTIONS.map((x) => sql`${x}`), sql`, `)})
         and ${inDay(sql`a.occurred_at`, day)}
       order by a.occurred_at, a.id
    `),
  );
  for (const r of rows) {
    const action = r.action as (typeof OVERRIDE_ACTIONS)[number];
    const meta = OVERRIDE_META[action];
    let amount: Money | null = null;
    try {
      if (action === 'salary_advance.override' && r.amount) amount = money(r.amount);
      if (action === 'credit_limit.overridden' && r.after_bal && r.lim) {
        const over = subtract(money(r.after_bal), money(r.lim));
        amount = compare(over, money('0')) > 0 ? over : null;
      }
    } catch {
      amount = null; // free-form audit JSON that is not a number: keep the hit, drop the figure, never fail the whole run
    }
    const who = r.who ?? 'Someone';
    out.push({
      kind: 'daily_override',
      key: `daily_override:${r.id}`,
      storeId: r.store_id ?? null,
      storeName: r.store_name ?? 'All stores',
      amount,
      who: r.who ?? null,
      text:
        `${who} ${meta.what}${amount ? ` by ${peso(amount)}` : ''}.` +
        (r.reason ? ` Reason given: “${clip(r.reason)}”.` : ' No reason was written.'),
      recordRoute: meta.route,
      recordHref: meta.href(r.entity_id ?? ''),
    });
  }
  // A journal entry posted into a closed period (period_overrides rows whose period was `closed` when posted: the ones that actually got past the lock).
  const locks = rowsOf(
    await tx.execute(sql`
      select o.id::text as id, o.reason, o.note, p.display_name as who, to_char(fp.starts_on, 'YYYY-MM') as period_label,
             (select l.store_id::text from journal_lines l where l.entry_id = o.entry_id and l.store_id is not null order by l.store_id limit 1) as store_id,
             (select s.name from journal_lines l join stores s on s.id = l.store_id where l.entry_id = o.entry_id order by l.store_id limit 1) as store_name
        from period_overrides o
        join persons p on p.id = o.actor_person_id
        join fiscal_periods fp on fp.id = o.period_id
       where o.org_id = ${orgId}
         and o.period_status_at_post = 'closed'
         and ${inDay(sql`o.created_at`, day)}
       order by o.created_at, o.id
    `),
  );
  for (const r of locks) {
    out.push({
      kind: 'daily_override',
      key: `daily_override:period:${r.id}`,
      storeId: r.store_id ?? null,
      storeName: r.store_name ?? 'All stores',
      amount: null,
      who: r.who ?? null,
      text: `${r.who} posted an entry into a closed period (${r.period_label}) with the period-lock override. Reason: ${String(r.reason).replace(/_/g, ' ')}${r.note ? ` — “${clip(r.note)}”` : ''}.`,
      recordRoute: '/reports/journal-lines',
      recordHref: '/reports/journal-lines',
    });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Rule 2 - self approval
// ---------------------------------------------------------------------------------------------

export async function selfApprovalHits(tx: Tx, orgId: string, day: string): Promise<DailyReviewHit[]> {
  const out: DailyReviewHit[] = [];
  const expenses = rowsOf(
    await tx.execute(sql`
      select e.id::text as id, e.store_id::text as store_id, s.name as store_name, p.display_name as who, e.total_amount::text as amount, c.category
        from expenses e
        join stores s on s.id = e.store_id
        join expense_categories c on c.id = e.category_id
        join persons p on p.id = e.approved_by
       where e.org_id = ${orgId}
         and e.status = 'posted'
         and e.approved_by is not null
         and e.approved_by = e.created_by
         and ${inDay(sql`e.posted_at`, day)}
       order by e.posted_at, e.id
    `),
  );
  for (const r of expenses) {
    out.push({
      kind: 'daily_self_approval',
      key: `daily_self_approval:expense:${r.id}`,
      storeId: r.store_id ?? null,
      storeName: r.store_name ?? '',
      amount: r.amount ?? null,
      who: r.who ?? null,
      text: `${r.who} recorded and approved their own ${peso(money(r.amount ?? '0'))} ${r.category} expense.`,
      recordRoute: '/expenses',
      recordHref: `/expenses/${r.id}`,
    });
  }
  const days = rowsOf(
    await tx.execute(sql`
      select d.id::text as id, d.store_id::text as store_id, s.name as store_name, d.business_date::text as business_date, p.display_name as who
        from sales_days d
        join stores s on s.id = d.store_id
        join persons p on p.id = d.verified_by
       where d.org_id = ${orgId}
         and d.status <> 'voided'
         and d.verified_by is not null
         and d.verified_by = d.submitted_by
         and ${inDay(sql`d.verified_at`, day)}
       order by d.verified_at, d.id
    `),
  );
  for (const r of days) {
    out.push({
      kind: 'daily_self_approval',
      key: `daily_self_approval:sales_day:${r.id}`,
      storeId: r.store_id ?? null,
      storeName: r.store_name ?? '',
      amount: null,
      who: r.who ?? null,
      text: `${r.who} submitted and verified the sales day of ${humanDay(r.business_date ?? day)} themselves.`,
      recordRoute: '/sales-days',
      recordHref: `/sales-days/${r.id}`,
    });
  }
  const cash = rowsOf(
    await tx.execute(sql`
      select c.id::text as id, c.store_id::text as store_id, s.name as store_name, p.display_name as who, c.approved_amount::text as amount, c.purpose
        from cash_requests c
        join stores s on s.id = c.store_id
        join persons p on p.id = c.approved_by
       where c.org_id = ${orgId}
         and c.status in ('approved','released','liquidated')
         and c.approved_by is not null
         and c.approved_by = c.created_by
         and c.decided_on = ${day}::date
       order by c.created_at, c.id
    `),
  );
  for (const r of cash) {
    out.push({
      kind: 'daily_self_approval',
      key: `daily_self_approval:cash_request:${r.id}`,
      storeId: r.store_id ?? null,
      storeName: r.store_name ?? '',
      amount: r.amount ?? null,
      who: r.who ?? null,
      text: `${r.who} raised and approved their own cash request${r.amount ? ` for ${peso(money(r.amount))}` : ''} (${clip(r.purpose, 60)}).`,
      recordRoute: '/cash-requests',
      recordHref: `/cash-requests/${r.id}`,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Rule 3 - a platform wastage closed "paid by platform" by a person
// ---------------------------------------------------------------------------------------------

export async function manualPlatformCloseHits(tx: Tx, orgId: string, day: string): Promise<DailyReviewHit[]> {
  const rows = rowsOf(
    await tx.execute(sql`
      select w.id::text as id, w.store_id::text as store_id, s.name as store_name, w.amount::text as amount, w.channel, w.order_ref, p.display_name as who
        from order_wastages w
        join stores s on s.id = w.store_id
        left join persons p on p.id = w.resolved_by
       where w.org_id = ${orgId}
         and w.status = 'resolved'
         and w.disposition = 'platform_paid'
         and w.resolved_by_settlement = false
         and ${inDay(sql`w.resolved_at`, day)}
       order by w.resolved_at, w.id
    `),
  );
  return rows.map((r) => ({
    kind: 'daily_manual_platform_close',
    key: `daily_manual_platform_close:${r.id}`,
    storeId: r.store_id ?? null,
    storeName: r.store_name ?? '',
    amount: r.amount ?? null,
    who: r.who ?? null,
    text: `${r.who ?? 'Someone'} marked a ${r.channel} wastage of ${peso(money(r.amount ?? '0'))}${r.order_ref ? ` (order ${r.order_ref})` : ''} “paid by platform” by hand. No settlement paid it.`,
    recordRoute: '/wastage',
    recordHref: `/wastage/${r.id}`,
  }));
}

// ---------------------------------------------------------------------------------------------
// Rule 4 - a big wastage
// ---------------------------------------------------------------------------------------------

/** `multiplierX100` is N in hundredths (3 is 300n), read by the domain from the business rule. A store with no earlier wastage has no "usual", so nothing fires. */
export async function bigWastageHits(tx: Tx, orgId: string, day: string, multiplierX100: bigint): Promise<DailyReviewHit[]> {
  const today = rowsOf(
    await tx.execute(sql`
      select w.id::text as id, w.store_id::text as store_id, s.name as store_name, w.amount::text as amount, w.channel, w.order_ref, p.display_name as who
        from order_wastages w
        join stores s on s.id = w.store_id
        left join persons p on p.id = w.created_by
       where w.org_id = ${orgId}
         and ${inDay(sql`w.created_at`, day)}
       order by w.created_at, w.id
    `),
  );
  if (today.length === 0) return [];
  const storeIds = [...new Set(today.map((r) => r.store_id as string))];
  const history = rowsOf(
    await tx.execute(sql`
      select w.store_id::text as store_id, w.amount::text as amount
        from order_wastages w
       where w.org_id = ${orgId}
         and w.store_id in (${sql.join(storeIds.map((x) => sql`${x}::uuid`), sql`, `)})
         and w.created_at < ${startOf(day)}
         and w.created_at >= ((${day}::date - ${BIG_WASTAGE_DAYS}::int)::timestamp at time zone 'Asia/Manila')
    `),
  );
  const byStore = new Map<string, Money[]>();
  for (const h of history) {
    const list = byStore.get(h.store_id as string) ?? [];
    list.push(money(h.amount ?? '0'));
    byStore.set(h.store_id as string, list);
  }
  const out: DailyReviewHit[] = [];
  for (const r of today) {
    const usual = medianMoney(byStore.get(r.store_id as string) ?? []);
    if (!usual) continue;
    const limit = multiplyByFraction(usual, multiplierX100, 100n);
    const amount = money(r.amount ?? '0');
    if (compare(amount, limit) <= 0) continue;
    out.push({
      kind: 'daily_big_wastage',
      key: `daily_big_wastage:${r.id}`,
      storeId: r.store_id ?? null,
      storeName: r.store_name ?? '',
      amount: r.amount ?? null,
      who: r.who ?? null,
      text: `A ${r.channel} wastage of ${peso(amount)}${r.order_ref ? ` (order ${r.order_ref})` : ''} is above ${peso(limit)}, this store’s usual of ${peso(usual)} times ${Number(multiplierX100) / 100}.`,
      recordRoute: '/wastage',
      recordHref: `/wastage/${r.id}`,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Rule 5 - a big expense (the T-639 thresholds)
// ---------------------------------------------------------------------------------------------

/** The day's expenses judged exactly as T-639's `singleExpenseOutliers` judges one (the same MAD limit and peso floor), narrowed to the business day. */
export async function bigExpenseHits(tx: Tx, orgId: string, day: string, thresholdsFor: ThresholdsFor): Promise<DailyReviewHit[]> {
  const rows = rowsOf(
    await tx.execute(sql`
      select e.id::text as id, e.store_id::text as store_id, s.name as store_name, e.category_id::text as category_id, c.category,
             e.business_date::text as business_date, e.total_amount::text as amount, sup.name as supplier_name, p.display_name as who
        from expenses e
        join stores s on s.id = e.store_id
        join expense_categories c on c.id = e.category_id
        join suppliers sup on sup.id = e.supplier_id
        left join persons p on p.id = e.created_by
       where e.org_id = ${orgId}
         and ${OPERATING}
         and e.business_date >= ${day}::date - ${OUTLIER_DAYS}::int
         and e.business_date <= ${day}::date
    `),
  );
  const groups = new Map<string, Row[]>();
  for (const r of rows) {
    const key = `${r.store_id}:${r.category_id}`;
    const list = groups.get(key);
    if (list) list.push(r);
    else groups.set(key, [r]);
  }
  const out: DailyReviewHit[] = [];
  for (const list of groups.values()) {
    if (list.length <= OUTLIER_MIN_HISTORY) continue;
    for (const r of list) {
      if (r.business_date !== day) continue;
      const t = thresholdsFor(r.category_id as string);
      const limit = outlierLimit(
        list.filter((o) => o.id !== r.id).map((o) => money(o.amount ?? '0')),
        t.outlierX100,
      );
      if (!limit || !isOutlier(money(r.amount ?? '0'), limit, t.minAmount)) continue;
      out.push({
        kind: 'daily_big_expense',
        key: `daily_big_expense:${r.id}`,
        storeId: r.store_id ?? null,
        storeName: r.store_name ?? '',
        amount: r.amount ?? null,
        who: r.who ?? null,
        text: `${peso(money(r.amount ?? '0'))} for ${r.category} to ${r.supplier_name} is far above the usual ${peso(limit.median)} for this category here.`,
        recordRoute: '/expenses',
        recordHref: `/expenses/${r.id}`,
      });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Rule 6 - a cash difference beyond the store's tolerance
// ---------------------------------------------------------------------------------------------

const ZERO = money('0');
const absMoney = (m: Money): Money => (compare(m, ZERO) < 0 ? subtract(ZERO, m) : m);

/**
 * Where v2 records "counted against expected": (a) the till's CLOSING count (`till_count_lines`, `counted - expected`, the shift's own business date) and (b) a remittance's custody
 * variance (`remittance_variances`, signed, on the date the batch touched). `tolerance` is the business rule `daily_review.cash_difference_tolerance`: a difference of exactly
 * the tolerance is fine, one centavo more is listed.
 */
export async function cashDifferenceHits(tx: Tx, orgId: string, day: string, tolerance: Money): Promise<DailyReviewHit[]> {
  const out: DailyReviewHit[] = [];
  const counts = rowsOf(
    await tx.execute(sql`
      select l.id::text as id, sh.store_id::text as store_id, s.name as store_name, p.display_name as who, (l.counted - l.expected)::text as diff, sh.shift_no::text as shift_no
        from till_count_lines l
        join till_custody_shifts sh on sh.id = l.shift_id
        join stores s on s.id = sh.store_id
        left join persons p on p.id = l.counted_by
       where sh.org_id = ${orgId}
         and l.moment = 'close'
         and sh.status <> 'voided'
         and sh.business_date = ${day}::date
       order by l.counted_at, l.id
    `),
  );
  for (const r of counts) {
    const diff = money(r.diff ?? '0');
    const size = absMoney(diff);
    if (compare(size, tolerance) <= 0) continue;
    out.push({
      kind: 'daily_cash_difference',
      key: `daily_cash_difference:till:${r.id}`,
      storeId: r.store_id ?? null,
      storeName: r.store_name ?? '',
      amount: size,
      who: r.who ?? null,
      text: `The closing till count of shift ${r.shift_no} was ${peso(size)} ${compare(diff, ZERO) < 0 ? 'short' : 'over'}, more than the ${peso(tolerance)} allowed.`,
      recordRoute: '/till',
      recordHref: '/till',
    });
  }
  const variances = rowsOf(
    await tx.execute(sql`
      select v.id::text as id, r.store_id::text as store_id, s.name as store_name, p.display_name as who, v.amount::text as diff
        from remittance_variances v
        join remittances r on r.id = v.remittance_id
        join stores s on s.id = r.store_id
        left join persons p on p.id = coalesce(r.accepted_by, r.created_by)
       where v.org_id = ${orgId}
         and r.status = 'posted'
         and v.business_date = ${day}::date
       order by v.created_at, v.id
    `),
  );
  for (const r of variances) {
    const diff = money(r.diff ?? '0');
    const size = absMoney(diff);
    if (compare(size, tolerance) <= 0) continue;
    out.push({
      kind: 'daily_cash_difference',
      key: `daily_cash_difference:remittance:${r.id}`,
      storeId: r.store_id ?? null,
      storeName: r.store_name ?? '',
      amount: size,
      who: r.who ?? null,
      text: `A remittance came in ${peso(size)} ${compare(diff, ZERO) < 0 ? 'short' : 'over'} what was owed, more than the ${peso(tolerance)} allowed.`,
      recordRoute: '/remittance',
      recordHref: '/remittance',
    });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Rule 7 - refunds and voids per cashier per day
// ---------------------------------------------------------------------------------------------

/**
 * One hit per (store, cashier) whose refunds + voided tables on the day are MORE than `maxCount`, or whose refunds add up to MORE than `maxAmount`.
 * Refunds are `pos_refunds` (by who recorded them, on the server's `recorded_at`); voids are voided `table_sessions` (by who voided, on the device's void time: the only void time kept).
 */
export async function refundVoidHits(tx: Tx, orgId: string, day: string, maxCount: number, maxAmount: Money): Promise<DailyReviewHit[]> {
  const rows = rowsOf(
    await tx.execute(sql`
      with ev as (
        select r.store_id, r.recorded_by as person_id, r.total as amount, true as is_refund
          from pos_refunds r
         where r.org_id = ${orgId} and ${inDay(sql`r.recorded_at`, day)}
        union all
        select t.store_id, t.voided_by, 0, false
          from table_sessions t
         where t.org_id = ${orgId} and t.status = 'voided' and t.voided_by is not null and ${inDay(sql`t.voided_at_device`, day)}
      )
      select ev.store_id::text as store_id, s.name as store_name, ev.person_id::text as person_id, p.display_name as who,
             (count(*) filter (where ev.is_refund))::text as refunds, (count(*) filter (where not ev.is_refund))::text as voids,
             coalesce(sum(ev.amount) filter (where ev.is_refund), 0)::text as amount
        from ev
        join stores s on s.id = ev.store_id
        left join persons p on p.id = ev.person_id
       group by ev.store_id, s.name, ev.person_id, p.display_name
       order by s.name, p.display_name
    `),
  );
  const out: DailyReviewHit[] = [];
  for (const r of rows) {
    const refunds = Number(r.refunds);
    const voids = Number(r.voids);
    const total = money(r.amount ?? '0');
    const tooMany = refunds + voids > maxCount;
    const tooMuch = compare(total, maxAmount) > 0;
    if (!tooMany && !tooMuch) continue;
    const parts = [refunds > 0 ? `${refunds} refund${refunds === 1 ? '' : 's'} (${peso(total)})` : null, voids > 0 ? `${voids} voided table${voids === 1 ? '' : 's'}` : null].filter(Boolean).join(' and ');
    out.push({
      kind: 'daily_refund_void',
      key: `daily_refund_void:${day}:${r.store_id}:${r.person_id}`,
      storeId: r.store_id ?? null,
      storeName: r.store_name ?? '',
      amount: compare(total, ZERO) > 0 ? total : null,
      who: r.who ?? null,
      text: `${r.who ?? 'A cashier'} did ${parts} in one day${tooMany ? `, more than ${maxCount} a day` : ''}${tooMuch ? `${tooMany ? ' and' : ','} more than ${peso(maxAmount)} refunded` : ''}.`,
      recordRoute: '/pos/receipts',
      recordHref: '/pos/receipts',
    });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Rule 8 - an earlier day's record changed today
// ---------------------------------------------------------------------------------------------

/** The audit actions that change a sales day after the fact (T-375 edit/re-import/platform figure, T-402 reopen), recorded by their screens against `sales_days`. */
const SALES_DAY_EDIT_ACTIONS = ['edit_sales_day', 'reimport_sales_day', 'set_platform_sales', 'sales_day.reopened'] as const;
/** A staged settlement day sent back or un-booked (T-511) - entity `settlement_day_lines`. */
const SETTLEMENT_DAY_EDIT_ACTIONS = ['settlement_day.reopened', 'settlement_day.unbooked'] as const;
const actionList = (xs: readonly string[]) => sql.join(xs.map((x) => sql`${x}`), sql`, `);

/**
 * Back-dating: something that belongs to an EARLIER business day was edited or voided on `day`. Entities covered:
 *   sales days           voided on `day` (the table's own void stamp) and edited / re-imported / platform-figure-set / reopened (audit_log on `sales_days`)
 *   expenses             voided on `day` (void stamp) for an earlier business date
 *   channel settlements  voided on `day` (void stamp) for an earlier business date; and a staged settlement day reopened / un-booked (audit_log on `settlement_day_lines`)
 *   wastages             a platform wastage re-opened by a settlement void (audit_log `order_wastage.reopened_by_settlement_void`) that was recorded on an earlier day. Wastages have no other
 *                        edit or void: a wastage change is otherwise unaudited, so nothing more can be said about them.
 */
export async function lateEditHits(tx: Tx, orgId: string, day: string): Promise<DailyReviewHit[]> {
  const out: DailyReviewHit[] = [];
  const push = (h: Omit<DailyReviewHit, 'kind'>) => out.push({ kind: 'daily_late_edit', ...h });

  const voidedDays = rowsOf(
    await tx.execute(sql`
      select d.id::text as id, d.store_id::text as store_id, s.name as store_name, d.business_date::text as business_date, p.display_name as who
        from sales_days d
        join stores s on s.id = d.store_id
        left join persons p on p.id = d.voided_by
       where d.org_id = ${orgId} and d.status = 'voided' and ${inDay(sql`d.voided_at`, day)} and d.business_date < ${day}::date
       order by d.voided_at, d.id
    `),
  );
  for (const r of voidedDays) {
    push({ key: `daily_late_edit:sales_day_void:${r.id}`, storeId: r.store_id ?? null, storeName: r.store_name ?? '', amount: null, who: r.who ?? null,
      text: `${r.who ?? 'Someone'} voided the sales day of ${humanDay(r.business_date ?? day)}, a day that was already over.`, recordRoute: '/sales-days', recordHref: `/sales-days/${r.id}` });
  }

  const editedDays = rowsOf(
    await tx.execute(sql`
      select a.id::text as id, a.action, d.id::text as day_id, d.store_id::text as store_id, s.name as store_name, d.business_date::text as business_date, p.display_name as who
        from audit_log a
        join sales_days d on d.id = a.entity_id and d.org_id = a.org_id
        join stores s on s.id = d.store_id
        left join persons p on p.id = a.actor_person_id
       where a.org_id = ${orgId} and a.entity = 'sales_days' and a.action in (${actionList(SALES_DAY_EDIT_ACTIONS)})
         and ${inDay(sql`a.occurred_at`, day)} and d.business_date < ${day}::date
       order by a.occurred_at, a.id
    `),
  );
  for (const r of editedDays) {
    push({ key: `daily_late_edit:sales_day:${r.id}`, storeId: r.store_id ?? null, storeName: r.store_name ?? '', amount: null, who: r.who ?? null,
      text: `${r.who ?? 'Someone'} changed the sales day of ${humanDay(r.business_date ?? day)} (${String(r.action).replace(/_/g, ' ')}), a day that was already over.`, recordRoute: '/sales-days', recordHref: `/sales-days/${r.day_id}` });
  }

  const expenses = rowsOf(
    await tx.execute(sql`
      select e.id::text as id, e.store_id::text as store_id, s.name as store_name, e.business_date::text as business_date, e.total_amount::text as amount, p.display_name as who
        from expenses e
        join stores s on s.id = e.store_id
        left join persons p on p.id = e.voided_by
       where e.org_id = ${orgId} and e.status = 'voided' and ${inDay(sql`e.voided_at`, day)} and e.business_date < ${day}::date
       order by e.voided_at, e.id
    `),
  );
  for (const r of expenses) {
    push({ key: `daily_late_edit:expense_void:${r.id}`, storeId: r.store_id ?? null, storeName: r.store_name ?? '', amount: r.amount ?? null, who: r.who ?? null,
      text: `${r.who ?? 'Someone'} voided a ${peso(money(r.amount ?? '0'))} expense of ${humanDay(r.business_date ?? day)}.`, recordRoute: '/expenses', recordHref: `/expenses/${r.id}` });
  }

  const settlements = rowsOf(
    await tx.execute(sql`
      select c.id::text as id, c.store_id::text as store_id, s.name as store_name, c.business_date::text as business_date, c.outstanding_cleared::text as amount, p.display_name as who
        from channel_settlements c
        join stores s on s.id = c.store_id
        left join persons p on p.id = c.voided_by
       where c.org_id = ${orgId} and c.status = 'voided' and ${inDay(sql`c.voided_at`, day)} and c.business_date < ${day}::date
       order by c.voided_at, c.id
    `),
  );
  for (const r of settlements) {
    push({ key: `daily_late_edit:settlement_void:${r.id}`, storeId: r.store_id ?? null, storeName: r.store_name ?? '', amount: r.amount ?? null, who: r.who ?? null,
      text: `${r.who ?? 'Someone'} voided the ${peso(money(r.amount ?? '0'))} platform settlement of ${humanDay(r.business_date ?? day)}.`, recordRoute: '/channel-settlements', recordHref: '/channel-settlements' });
  }

  const stagedDays = rowsOf(
    await tx.execute(sql`
      select a.id::text as id, a.action, l.store_id::text as store_id, s.name as store_name, l.sales_date::text as sales_date, l.net_payout::text as amount, p.display_name as who
        from audit_log a
        join settlement_day_lines l on l.id = a.entity_id and l.org_id = a.org_id
        join stores s on s.id = l.store_id
        left join persons p on p.id = a.actor_person_id
       where a.org_id = ${orgId} and a.entity = 'settlement_day_lines' and a.action in (${actionList(SETTLEMENT_DAY_EDIT_ACTIONS)})
         and ${inDay(sql`a.occurred_at`, day)} and l.sales_date < ${day}::date
       order by a.occurred_at, a.id
    `),
  );
  for (const r of stagedDays) {
    push({ key: `daily_late_edit:settlement_day:${r.id}`, storeId: r.store_id ?? null, storeName: r.store_name ?? '', amount: r.amount ?? null, who: r.who ?? null,
      text: `${r.who ?? 'Someone'} ${r.action === 'settlement_day.unbooked' ? 'took back the booking of' : 'reopened'} the platform settlement day of ${humanDay(r.sales_date ?? day)}.`, recordRoute: '/channel-settlements/review', recordHref: '/channel-settlements/review' });
  }

  const wastages = rowsOf(
    await tx.execute(sql`
      select a.id::text as id, w.id::text as wastage_id, w.store_id::text as store_id, s.name as store_name, w.amount::text as amount, p.display_name as who,
             to_char(w.created_at at time zone 'Asia/Manila', 'YYYY-MM-DD') as made_on
        from audit_log a
        join order_wastages w on w.id = a.entity_id and w.org_id = a.org_id
        join stores s on s.id = w.store_id
        left join persons p on p.id = a.actor_person_id
       where a.org_id = ${orgId} and a.entity = 'order_wastages' and a.action = 'order_wastage.reopened_by_settlement_void'
         and ${inDay(sql`a.occurred_at`, day)} and w.created_at < ${startOf(day)}
       order by a.occurred_at, a.id
    `),
  );
  for (const r of wastages) {
    push({ key: `daily_late_edit:wastage:${r.id}`, storeId: r.store_id ?? null, storeName: r.store_name ?? '', amount: r.amount ?? null, who: r.who ?? null,
      text: `A ${peso(money(r.amount ?? '0'))} wastage of ${humanDay(r.made_on ?? day)} was set back to open when ${r.who ?? 'someone'} voided the settlement that paid it.`, recordRoute: '/wastage', recordHref: `/wastage/${r.wastage_id}` });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Rule 9 - expected but absent
// ---------------------------------------------------------------------------------------------

/** One hit per missing thing for `day`. A hit has no amount (null) unless the missing thing is a payout. */
export async function missingHits(tx: Tx, orgId: string, day: string): Promise<DailyReviewHit[]> {
  const out: DailyReviewHit[] = [];
  const push = (h: Omit<DailyReviewHit, 'kind'>) => out.push({ kind: 'daily_missing', ...h });

  // a. A store that keeps sales days (it has at least one live one before `day`) has none submitted for `day`.
  const noSales = rowsOf(
    await tx.execute(sql`
      select s.id::text as store_id, s.name as store_name
        from stores s
       where s.org_id = ${orgId} and s.is_active
         and exists (select 1 from sales_days o where o.org_id = s.org_id and o.store_id = s.id and o.status <> 'voided' and o.business_date < ${day}::date)
         and not exists (select 1 from sales_days d where d.org_id = s.org_id and d.store_id = s.id and d.business_date = ${day}::date and d.status in ('submitted', 'verified'))
       order by s.name
    `),
  );
  for (const r of noSales) {
    push({ key: `daily_missing:sales_day:${day}:${r.store_id}`, storeId: r.store_id ?? null, storeName: r.store_name ?? '', amount: null, who: null,
      text: `No sales day was submitted for ${humanDay(day)}.`, recordRoute: '/sales-days', recordHref: '/sales-days' });
  }

  // b. A store linked to the v1 POS (a live link that already existed that day) has no imported day feed for `day`.
  const noImport = rowsOf(
    await tx.execute(sql`
      select s.id::text as store_id, s.name as store_name
        from pos_v1_store_links k
        join stores s on s.id = k.store_id
       where k.org_id = ${orgId} and k.unlinked_at is null and k.created_at < ((${day}::date + 1)::timestamp at time zone 'Asia/Manila')
         and not exists (select 1 from pos_v1_day_feeds f where f.org_id = k.org_id and f.store_id = k.store_id and f.business_date = ${day}::date and f.kind = 'sales')
       order by s.name
    `),
  );
  for (const r of noImport) {
    push({ key: `daily_missing:pos_import:${day}:${r.store_id}`, storeId: r.store_id ?? null, storeName: r.store_name ?? '', amount: null, who: null,
      text: `The POS day of ${humanDay(day)} was not imported for this store.`, recordRoute: '/sales-days', recordHref: '/sales-days' });
  }

  // c. Clocked in, never clocked out (the day's own `missing_out` anomaly).
  const noOut = rowsOf(
    await tx.execute(sql`
      select a.id::text as id, a.store_id::text as store_id, s.name as store_name, p.display_name as who
        from attendance_days a
        join stores s on s.id = a.store_id
        join persons p on p.id = a.person_id
       where a.org_id = ${orgId} and a.shift_day = ${day}::date and 'missing_out' = any(a.anomalies)
       order by s.name, p.display_name
    `),
  );
  for (const r of noOut) {
    push({ key: `daily_missing:time_out:${r.id}`, storeId: r.store_id ?? null, storeName: r.store_name ?? '', amount: null, who: r.who ?? null,
      text: `${r.who} clocked in on ${humanDay(day)} and has no time-out.`, recordRoute: '/attendance', recordHref: '/attendance' });
  }

  // d. A staged settlement day that has a payout file but nothing on our books to match it to.
  const noMatch = rowsOf(
    await tx.execute(sql`
      select l.id::text as id, l.store_id::text as store_id, s.name as store_name, l.platform, l.net_payout::text as amount
        from settlement_day_lines l
        join stores s on s.id = l.store_id
       where l.org_id = ${orgId} and l.is_current and l.sales_date = ${day}::date and l.payout_upload_id is not null
         and l.review_state = 'pending' and l.recorded_figure is null
       order by s.name, l.platform, l.id
    `),
  );
  for (const r of noMatch) {
    push({ key: `daily_missing:settlement_match:${r.id}`, storeId: r.store_id ?? null, storeName: r.store_name ?? '', amount: r.amount ?? null, who: null,
      text: `The ${r.platform} payout file lists ${peso(money(r.amount ?? '0'))} for ${humanDay(day)} but no sales figure was recorded to match it.`, recordRoute: '/channel-settlements/review', recordHref: '/channel-settlements/review' });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Rule 10 - a salary advance above the person's usual, or to someone who is overdue
// ---------------------------------------------------------------------------------------------

/**
 * An advance PAID on `day` (a voided one was not granted) that is more than N times the median of the same person's earlier paid advances (`multiplierX100`, hundredths; a person's
 * first advance has no usual), or that went to someone with an earlier advance still unrecovered (its deduction agreement still 'active') after more than `overdueDays` days.
 */
export async function advanceHits(tx: Tx, orgId: string, day: string, multiplierX100: bigint, overdueDays: number): Promise<DailyReviewHit[]> {
  const todays = rowsOf(
    await tx.execute(sql`
      select a.id::text as id, a.person_id::text as person_id, a.store_id::text as store_id, s.name as store_name, a.amount::text as amount, p.display_name as person_name, r.display_name as who,
             (select count(*) from salary_advances o
                join staff_deduction_agreements d on d.org_id = o.org_id and d.source_entry_id = o.journal_entry_id and d.source_type = 'salary_advance' and d.status = 'active'
               where o.org_id = a.org_id and o.person_id = a.person_id and o.status = 'paid'
                 and o.recorded_at < ((${day}::date - ${overdueDays}::int)::timestamp at time zone 'Asia/Manila'))::text as overdue
        from salary_advances a
        join stores s on s.id = a.store_id
        join persons p on p.id = a.person_id
        left join persons r on r.id = a.recorded_by
       where a.org_id = ${orgId} and a.status = 'paid' and ${inDay(sql`a.recorded_at`, day)}
       order by a.recorded_at, a.id
    `),
  );
  if (todays.length === 0) return [];
  const personIds = [...new Set(todays.map((r) => r.person_id as string))];
  const history = rowsOf(
    await tx.execute(sql`
      select o.person_id::text as person_id, o.amount::text as amount
        from salary_advances o
       where o.org_id = ${orgId} and o.status = 'paid' and o.person_id in (${sql.join(personIds.map((x) => sql`${x}::uuid`), sql`, `)})
         and o.recorded_at < ${startOf(day)}
    `),
  );
  const byPerson = new Map<string, Money[]>();
  for (const h of history) {
    const list = byPerson.get(h.person_id as string) ?? [];
    list.push(money(h.amount ?? '0'));
    byPerson.set(h.person_id as string, list);
  }
  const out: DailyReviewHit[] = [];
  for (const r of todays) {
    const amount = money(r.amount ?? '0');
    const usual = medianMoney(byPerson.get(r.person_id as string) ?? []);
    const limit = usual ? multiplyByFraction(usual, multiplierX100, 100n) : null;
    const aboveUsual = limit !== null && compare(amount, limit) > 0;
    const overdue = Number(r.overdue ?? '0');
    if (!aboveUsual && overdue === 0) continue;
    const why = [
      aboveUsual && usual && limit ? `more than ${peso(limit)}, ${Number(multiplierX100) / 100} times ${r.person_name}’s usual ${peso(usual)}` : null,
      overdue > 0 ? `${r.person_name} still owes ${overdue === 1 ? 'an earlier advance' : `${overdue} earlier advances`} from more than ${overdueDays} days ago` : null,
    ]
      .filter(Boolean)
      .join('; and ');
    out.push({
      kind: 'daily_advance',
      key: `daily_advance:${r.id}`,
      storeId: r.store_id ?? null,
      storeName: r.store_name ?? '',
      amount,
      who: r.who ?? null,
      text: `${r.who ?? 'Someone'} gave ${r.person_name} a ${peso(amount)} salary advance: ${why}.`,
      recordRoute: '/salary-advances',
      recordHref: '/salary-advances',
    });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// The stored digest
// ---------------------------------------------------------------------------------------------

/** Biggest amount first (a hit with no amount after the ones with one), then store, then key, so the page and a re-run order the same. */
export function rankHits(hits: readonly DailyReviewHit[]): DailyReviewHit[] {
  return [...hits].sort((a, b) => {
    const x = a.amount === null ? null : money(a.amount);
    const y = b.amount === null ? null : money(b.amount);
    if (x !== null && y !== null) {
      const c = compare(y, x);
      if (c !== 0) return c;
    } else if (x !== null) return -1;
    else if (y !== null) return 1;
    return a.storeName.localeCompare(b.storeName) || a.key.localeCompare(b.key);
  });
}

export interface StoredDailyReview {
  readonly businessDay: string;
  readonly generatedAt: Date;
  readonly hits: readonly DailyReviewHit[];
  readonly summary: string | null;
  readonly status: string;
}

/** Idempotent per (org, day): a re-run REPLACES the day's hits in place, never adds a second row. */
export async function upsertDailyReview(tx: Tx, input: { orgId: string; businessDay: string; hits: readonly DailyReviewHit[] }): Promise<void> {
  await tx
    .insert(dailyReviews)
    .values({ orgId: input.orgId, businessDay: input.businessDay, hits: [...input.hits], status: 'rules_only' })
    .onConflictDoUpdate({
      target: [dailyReviews.orgId, dailyReviews.businessDay],
      set: { generatedAt: sql`now()`, hits: [...input.hits], summary: null, model: null, cost: sql`null`, status: 'rules_only' },
    });
}

export async function findDailyReview(tx: Tx, orgId: string, businessDay: string): Promise<StoredDailyReview | null> {
  const [row] = await tx
    .select()
    .from(dailyReviews)
    .where(and(eq(dailyReviews.orgId, orgId), eq(dailyReviews.businessDay, businessDay)))
    .limit(1);
  if (!row) return null;
  return { businessDay: row.businessDay, generatedAt: row.generatedAt, hits: row.hits, summary: row.summary, status: row.status };
}

// ---------------------------------------------------------------------------------------------
// Rules 11 and 12 - a customer or supplier added (Ian, 22 Dec 2026: a cashier may add either; each is active at once and a manager reviews it)
// ---------------------------------------------------------------------------------------------

export interface AddedVendorRow {
  readonly type: 'customer' | 'supplier';
  readonly id: string;
  readonly name: string;
  readonly status: string;
  readonly createdAt: Date;
  readonly addedBy: string | null;
  readonly addedByRole: string | null;
  readonly storeId: string | null;
  readonly storeName: string | null;
  readonly reviewedBy: string | null;
  readonly reviewedAt: Date | null;
  readonly reviewNote: string | null;
}

/** The finding key a vendor's review is stored under (`finding_acknowledgements`), shared by the nightly hit and the review page. */
export const addedVendorKey = (type: 'customer' | 'supplier', id: string): string => `daily_new_${type}:${id}`;

/**
 * Every customer and supplier ADDED by staff (not by someone who already held the adding right; see byStaff) between two Manila days (inclusive), newest first, with who added it (name, role, the store of their open job) and whether a manager has reviewed it.
 * Customers and suppliers are organisation-wide master data, so nothing here is store-limited: the caller decides who may read it.
 */
export async function listAddedVendors(tx: Tx, orgId: string, input: { fromDay: string; toDay: string }): Promise<AddedVendorRow[]> {
  // Ian, 22 Dec 2026: only rows added by someone who did NOT already hold the adding right (admin/super_admin for a customer, manager and up for a supplier). (created_by is NOT NULL: a master-data / ETL load runs as an administrator, so its rows are left out too.)
  const byStaff = (col: SQL, heldBy: string[]) =>
    sql`not exists (select 1 from person_roles pr where pr.person_id = ${col} and pr.org_id = ${orgId} and pr.revoked_at is null and pr.role in (${sql.join(heldBy.map((r) => sql`${r}`), sql`, `)}))`;
  const inRange = (col: SQL) => sql`(${col} >= ${startOf(input.fromDay)} and ${col} < ((${input.toDay}::date + 1)::timestamp at time zone 'Asia/Manila'))`;
  const rows = (await tx.execute(sql`
    select v.type, v.id, v.name, v.status, v.created_at, p.display_name as added_by, role.role as added_by_role,
           emp.store_id, emp.store_name, ack.reviewed_by, ack.reviewed_at, ack.note as review_note
      from (
        select 'customer' as type, c.id::text as id, c.name, c.status, c.created_at, c.created_by
          from customers c where c.org_id = ${orgId} and ${inRange(sql`c.created_at`)} and ${byStaff(sql`c.created_by`, ['admin', 'super_admin'])}
        union all
        select 'supplier' as type, s.id::text as id, s.name, s.status, s.created_at, s.created_by
          from suppliers s where s.org_id = ${orgId} and ${inRange(sql`s.created_at`)} and ${byStaff(sql`s.created_by`, ['manager', 'admin', 'super_admin'])}
      ) v
      left join persons p on p.id = v.created_by
      left join lateral (select r.role from person_roles r where r.person_id = v.created_by and r.org_id = ${orgId} and r.revoked_at is null limit 1) role on true
      left join lateral (
        select e.store_id::text as store_id, st.name as store_name from employments e join stores st on st.id = e.store_id
         where e.person_id = v.created_by and e.ended_on is null order by e.started_on limit 1
      ) emp on true
      left join lateral (
        select a.note, a.acknowledged_at as reviewed_at, ap.display_name as reviewed_by from finding_acknowledgements a join persons ap on ap.id = a.acknowledged_by
         where a.org_id = ${orgId} and a.finding_key = ('daily_new_' || v.type || ':' || v.id) and a.expires_at > now() order by a.acknowledged_at desc limit 1
      ) ack on true
     order by v.created_at desc, v.id
  `)) as unknown as Record<string, unknown>[];
  const s = (x: unknown): string | null => (x === null || x === undefined ? null : String(x));
  return rows.map((r) => ({
    type: r.type as 'customer' | 'supplier',
    id: String(r.id),
    name: String(r.name),
    status: String(r.status),
    createdAt: new Date(r.created_at as string | Date),
    addedBy: s(r.added_by),
    addedByRole: s(r.added_by_role),
    storeId: s(r.store_id),
    storeName: s(r.store_name),
    reviewedBy: s(r.reviewed_by),
    reviewedAt: r.reviewed_at ? new Date(r.reviewed_at as string | Date) : null,
    reviewNote: s(r.review_note),
  }));
}

async function addedVendorHits(tx: Tx, orgId: string, day: string, type: 'customer' | 'supplier'): Promise<DailyReviewHit[]> {
  const rows = await listAddedVendors(tx, orgId, { fromDay: day, toDay: day });
  return rows
    .filter((r) => r.type === type)
    .map((r) => ({
      kind: type === 'customer' ? 'daily_new_customer' : 'daily_new_supplier',
      key: addedVendorKey(type, r.id),
      storeId: r.storeId,
      storeName: r.storeName ?? 'All stores',
      amount: null,
      who: r.addedBy,
      text: `${r.addedBy ?? 'Someone'}${r.addedByRole ? ` (${r.addedByRole})` : ''} added the ${type} “${clip(r.name, 80)}”. It is active and can be used already; look it over.`,
      recordRoute: type === 'customer' ? '/customers' : '/ap/suppliers',
      recordHref: type === 'customer' ? `/customers/${r.id}` : `/ap/suppliers/${r.id}`,
    }));
}

export const newCustomerHits = (tx: Tx, orgId: string, day: string): Promise<DailyReviewHit[]> => addedVendorHits(tx, orgId, day, 'customer');
export const newSupplierHits = (tx: Tx, orgId: string, day: string): Promise<DailyReviewHit[]> => addedVendorHits(tx, orgId, day, 'supplier');