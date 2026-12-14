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
 *
 * ## The day
 * `day` is a Manila business date (`YYYY-MM-DD`). A timestamp belongs to that day when its Manila calendar date is it. The caller names the day; no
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
export const DAILY_RECORD_ROUTES = ['/salary-advances', '/customers', '/attendance', '/sales-days', '/reports/journal-lines', '/expenses', '/cash-requests', '/wastage'] as const;

/** The wastage look-back for "the store's own usual". */
export const BIG_WASTAGE_DAYS = 60;

export const DAILY_KINDS = [
  'daily_override',
  'daily_self_approval',
  'daily_manual_platform_close',
  'daily_big_wastage',
  'daily_big_expense',
] as const;
export type DailyKind = (typeof DAILY_KINDS)[number];

const peso = (m: Money): string => formatMoney(m);
const humanDay = (businessDate: string): string => mediumBusinessDate(parseBusinessDate(businessDate));
/** The Manila calendar date of a timestamptz column expression. */
const manilaDate = (col: SQL) => sql`(${col} at time zone 'Asia/Manila')::date`;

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
         and ${manilaDate(sql`a.occurred_at`)} = ${day}::date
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
         and ${manilaDate(sql`o.created_at`)} = ${day}::date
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
         and ${manilaDate(sql`e.posted_at`)} = ${day}::date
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
         and ${manilaDate(sql`d.verified_at`)} = ${day}::date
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
         and ${manilaDate(sql`w.resolved_at`)} = ${day}::date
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
         and ${manilaDate(sql`w.created_at`)} = ${day}::date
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
         and ${manilaDate(sql`w.created_at`)} < ${day}::date
         and ${manilaDate(sql`w.created_at`)} >= ${day}::date - ${BIG_WASTAGE_DAYS}::int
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
