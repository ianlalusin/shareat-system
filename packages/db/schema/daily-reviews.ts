/**
 * T-717 S1 (migration 0320) - the stored daily review: what every store recorded on ONE business day that deserves a human look.
 * docs/tasks/717-daily-ai-review.md.
 *
 * One row per (organisation, business day). The nightly job REPLACES the row on a re-run (idempotent), so a re-read is free and the page and the
 * (later) email show the same thing. `hits` holds the rule-found hits exactly as produced (kind, store, amount, who, one plain sentence, the record's
 * link); the page filters them again on every read to the viewer's own stores and records. `summary`/`model`/`cost` stay null until the AI slice (S3);
 * `status` is `rules_only` until then. The review READS and REPORTS: nothing here changes, approves, voids or posts anything.
 *
 * NOTE: hand-added in migration 0320 - ENABLE + FORCE RLS and the policy `daily_reviews_org_isolation` (app_current_org()), the grants (SELECT, INSERT and
 * UPDATE on the replaceable columns; no DELETE), the status/amount-shape CHECKs and the unique index `daily_reviews_org_day_key` (org_id, business_day).
 * There is no other `*_id` column than `org_id`, so no same-org FK is needed.
 */
import { sql } from 'drizzle-orm';
import { check, date, jsonb, numeric, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { organizations } from './organizations';

export const DAILY_REVIEW_STATUSES = ['rules_only', 'ai_summarised', 'ai_failed'] as const;
export type DailyReviewStatus = (typeof DAILY_REVIEW_STATUSES)[number];

/** One hit, as stored. Money is a numeric string (pesos, two decimals); never a float. */
export interface DailyReviewHit {
  readonly kind: string;
  /** Stable identity (`daily_x:<record id>`), also the finding-acknowledgement key. */
  readonly key: string;
  /** Null for an organisation-level hit (visible only to a viewer who is not store-limited). */
  readonly storeId: string | null;
  readonly storeName: string;
  /** What the hit is worth, for ranking; null when the kind has no amount. */
  readonly amount: string | null;
  /** The person the hit names (display name), if any. */
  readonly who: string | null;
  /** One plain sentence. */
  readonly text: string;
  /** The ERP screen that gates the record (`ROUTE_CAPABILITY` key): a viewer who cannot open it never sees the hit. */
  readonly recordRoute: string;
  /** Where the record opens. */
  readonly recordHref: string;
}

export const dailyReviews = pgTable(
  'daily_reviews',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    /** The Manila business day reviewed. */
    businessDay: date('business_day', { mode: 'string' }).notNull(),
    generatedAt: timestamp('generated_at', { withTimezone: true }).notNull().defaultNow(),
    hits: jsonb('hits').$type<DailyReviewHit[]>().notNull().default(sql`'[]'::jsonb`),
    /** The model's paragraph (S3); null until then. */
    summary: text('summary'),
    model: text('model'),
    cost: numeric('cost', { precision: 14, scale: 4 }),
    status: text('status', { enum: DAILY_REVIEW_STATUSES }).notNull().default('rules_only'),
  },
  (t) => [
    uniqueIndex('daily_reviews_org_day_key').on(t.orgId, t.businessDay),
    check('daily_reviews_status_check', sql`${t.status} in ('rules_only', 'ai_summarised', 'ai_failed')`),
    check('daily_reviews_hits_array_check', sql`jsonb_typeof(${t.hits}) = 'array'`),
    check('daily_reviews_cost_check', sql`${t.cost} is null or ${t.cost} >= 0`),
    check('daily_reviews_cost_finite_check', sql`${t.cost} > '-Infinity'::numeric and ${t.cost} < 'Infinity'::numeric`),
  ],
);

export type DailyReviewRow = typeof dailyReviews.$inferSelect;
