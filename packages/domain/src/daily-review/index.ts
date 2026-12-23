/**
 * T-717 S1 - the daily review: what every store recorded on one business day that deserves a human look. docs/tasks/717-daily-ai-review.md.
 *
 * ⭐ **Rules find; nothing here decides, changes, approves, voids or posts.** Each rule is a deterministic question (`dailyReviewRepo`, SQL only there) asked of ONE
 * Manila business day. The nightly job (`runDailyReview` in `../scheduler`) stores the day's hits in `daily_reviews`, replacing the row on a re-run. The page reads the
 * stored row and filters it AGAIN to the viewer: only stores they hold `view_daily_review` for, and only kinds whose record they could open. S1 writes no summary and sends
 * no email (S3/S4).
 *
 * Acknowledging a hit reuses the findings watchdog's acknowledgement (`finding_acknowledgements`, 30 days, re-accepted not forgotten). It never touches the record.
 */
import { apRepo, customersRepo, dailyReviewRepo, findingsRepo, type Tx } from '@shareat/db';
import { authorize, type Actor } from '@shareat/auth';
import { addDays, toBusinessDate } from '@shareat/core/datetime';
import { fromCentavos } from '@shareat/core/money';
import { ACKNOWLEDGEMENT_DAYS, expenseAlertThresholds } from '../findings';
import { loadRuleBook } from '../business-rules/rules';
import { refuse } from '../shared/refusal';
import { assertFieldRules } from '../shared/field-rules-assert';
import { ADDED_VENDOR_REVIEW_RULES, DAILY_REVIEW_ACK_RULES } from '../field-rules/daily-review';

export type DailyReviewHit = dailyReviewRepo.DailyReviewHit;

/** Every threshold of the review: a business rule each (the 'Daily review' group on /settings/business-rules), read with its default when no row was ever set. */
export const DAILY_REVIEW_RULE_KEYS = [
  'daily_review.big_wastage_multiplier',
  'daily_review.cash_difference_tolerance',
  'daily_review.refund_void_max_count',
  'daily_review.refund_void_max_amount',
  'daily_review.advance_usual_multiplier',
  'daily_review.advance_overdue_days',
] as const;

/** The business day the nightly job reviews: yesterday, in Manila. */
export function dailyReviewDay(now: Date = new Date()): string {
  return addDays(toBusinessDate(now), -1);
}

const YMD = /^\d{4}-\d{2}-\d{2}$/;

export function isReviewDay(day: string): boolean {
  if (!YMD.test(day)) return false;
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  const at = new Date(Date.UTC(y, m - 1, d));
  return at.getUTCFullYear() === y && at.getUTCMonth() === m - 1 && at.getUTCDate() === d;
}

/** What the ten rules found for `day`, ranked: biggest amount first. Pure reads. */
export async function reviewDay(tx: Tx, orgId: string, day: string): Promise<DailyReviewHit[]> {
  if (!isReviewDay(day)) throw refuse(`reviewDay: ${day} is not a date.`, 'That is not a date.');
  const book = await loadRuleBook(tx, orgId, [...DAILY_REVIEW_RULE_KEYS]);
  const rule = (key: (typeof DAILY_REVIEW_RULE_KEYS)[number]) => book.valueOn(key, day);
  const wastageX100 = rule('daily_review.big_wastage_multiplier').times();
  const thresholds = await expenseAlertThresholds(tx, orgId, day);
  const hits = [
    ...(await dailyReviewRepo.overrideHits(tx, orgId, day)),
    ...(await dailyReviewRepo.selfApprovalHits(tx, orgId, day)),
    ...(await dailyReviewRepo.manualPlatformCloseHits(tx, orgId, day)),
    ...(await dailyReviewRepo.bigWastageHits(tx, orgId, day, wastageX100)),
    ...(await dailyReviewRepo.bigExpenseHits(tx, orgId, day, () => thresholds)),
    ...(await dailyReviewRepo.cashDifferenceHits(tx, orgId, day, fromCentavos(rule('daily_review.cash_difference_tolerance').centavos()))),
    ...(await dailyReviewRepo.refundVoidHits(tx, orgId, day, rule('daily_review.refund_void_max_count').count(), fromCentavos(rule('daily_review.refund_void_max_amount').centavos()))),
    ...(await dailyReviewRepo.lateEditHits(tx, orgId, day)),
    ...(await dailyReviewRepo.missingHits(tx, orgId, day)),
    ...(await dailyReviewRepo.advanceHits(tx, orgId, day, rule('daily_review.advance_usual_multiplier').times(), rule('daily_review.advance_overdue_days').days())),
    ...(await dailyReviewRepo.newCustomerHits(tx, orgId, day)),
    ...(await dailyReviewRepo.newSupplierHits(tx, orgId, day)),
  ];
  return dailyReviewRepo.rankHits(hits);
}

/** Computes and STORES one day's review for one organisation. Idempotent: a re-run replaces the day's row, it never adds a second. */
export async function storeDailyReview(tx: Tx, orgId: string, day: string): Promise<{ hits: number }> {
  const hits = await reviewDay(tx, orgId, day);
  await dailyReviewRepo.upsertDailyReview(tx, { orgId, businessDay: day, hits });
  return { hits: hits.length };
}

/** How the page asks "which stores may this viewer open for this kind of record": `undefined` = every store, a list = just those. */
export type StoreScopeFor = (recordRoute: string) => readonly string[] | undefined;

/**
 * ⭐ The read filter. A hit is shown only when its store is one the viewer holds `view_daily_review` for AND one where they could open the record's own screen.
 * An organisation-level hit (no store) is shown only to a viewer who is not store-limited on both. `onlyStore` is the top-bar store narrowing the page.
 */
export function visibleHits(
  hits: readonly DailyReviewHit[],
  reviewStores: readonly string[] | undefined,
  recordStoresFor: StoreScopeFor,
  onlyStore?: string,
): DailyReviewHit[] {
  const inList = (list: readonly string[] | undefined, storeId: string | null): boolean => (list === undefined ? true : storeId !== null && list.includes(storeId));
  return hits.filter((h) => (onlyStore ? h.storeId === onlyStore : true) && inList(reviewStores, h.storeId) && inList(recordStoresFor(h.recordRoute), h.storeId));
}

export interface DailyReviewViewHit extends DailyReviewHit {
  readonly acknowledgedBy: string | null;
  readonly acknowledgementNote: string | null;
  readonly acknowledgementExpiresAt: Date | null;
}

export interface DailyReviewView {
  readonly businessDay: string;
  /** `null` = the job has not run for this day. */
  readonly generatedAt: Date | null;
  readonly status: string | null;
  readonly hits: readonly DailyReviewViewHit[];
}

/** The stored review of `day`, filtered to the viewer (see `visibleHits`), each hit marked with its live acknowledgement. */
export async function readDailyReview(
  tx: Tx,
  actor: Actor,
  input: { businessDay: string; reviewStores: readonly string[] | undefined; recordStoresFor: StoreScopeFor; onlyStore?: string },
): Promise<DailyReviewView> {
  if (!isReviewDay(input.businessDay)) throw refuse(`readDailyReview: ${input.businessDay} is not a date.`, 'That is not a date.');
  const stored = await dailyReviewRepo.findDailyReview(tx, actor.orgId, input.businessDay);
  if (!stored) return { businessDay: input.businessDay, generatedAt: null, status: null, hits: [] };
  const shown = visibleHits(stored.hits, input.reviewStores, input.recordStoresFor, input.onlyStore);
  const acks = await findingsRepo.liveAcknowledgements(tx, actor.orgId);
  return {
    businessDay: input.businessDay,
    generatedAt: stored.generatedAt,
    status: stored.status,
    hits: shown.map((h) => {
      const ack = acks.get(h.key);
      return { ...h, acknowledgedBy: ack?.acknowledgedBy ?? null, acknowledgementNote: ack?.note ?? null, acknowledgementExpiresAt: ack?.expiresAt ?? null };
    }),
  };
}

/**
 * "I have seen this." Reuses the findings acknowledgement: 30 days, then the hit is open again on its own. Needs `view_daily_review` at the hit's store (org-wide for a
 * store-less hit). It cannot be planted ahead of a hit: the key must be in the stored review of that day. Nothing about the record changes.
 */
export async function acknowledgeDailyHit(
  tx: Tx,
  actor: Actor,
  input: { businessDay: string; key: string; note?: string | null; reviewStores: readonly string[] | undefined; recordStoresFor: StoreScopeFor },
): Promise<{ expiresAt: Date }> {
  if (!isReviewDay(input.businessDay)) throw refuse(`acknowledgeDailyHit: ${input.businessDay} is not a date.`, 'That date isn’t a review day.');
  const stored = await dailyReviewRepo.findDailyReview(tx, actor.orgId, input.businessDay);
  const found = stored?.hits.find((h) => h.key === input.key);
  // A line the viewer could not see is the same answer as a line that is not there.
  const hit = found && visibleHits([found], input.reviewStores, input.recordStoresFor).length === 1 ? found : undefined;
  if (!hit) {
    throw refuse(`acknowledgeDailyHit: ${input.key} is not in the review of ${input.businessDay}.`, 'That line is not in this day’s review, so there is nothing to mark as seen.');
  }
  await authorize(tx, actor, 'view_daily_review', hit.storeId ? { storeId: hit.storeId } : {});
  // Authorize first, then the note rule (T-440 S9 order); the action cannot know the hit's store, so the server-side assert lives here.
  assertFieldRules(DAILY_REVIEW_ACK_RULES, { note: input.note ?? null });
  const expiresAt = new Date(Date.now() + ACKNOWLEDGEMENT_DAYS * 86_400_000);
  await findingsRepo.insertAcknowledgement(tx, {
    orgId: actor.orgId,
    storeId: hit.storeId,
    findingKey: hit.key,
    kind: hit.kind,
    note: input.note?.trim().slice(0, 500) || null,
    acknowledgedBy: actor.personId,
    expiresAt,
  });
  return { expiresAt };
}

// ---------------------------------------------------------------------------------------------
// Added customers and suppliers: the manager's daily summary and review (Ian, 22 Dec 2026)
// ---------------------------------------------------------------------------------------------

export type AddedVendorRow = dailyReviewRepo.AddedVendorRow;

/** Who may read the added-vendor list and mark one reviewed: whoever holds `approve_supplier` (managers and admins by role; customers and suppliers are both organisation-wide master data). Refuses everyone else. */
export async function readAddedVendors(tx: Tx, actor: Actor, input: { fromDay: string; toDay: string }): Promise<AddedVendorRow[]> {
  await authorize(tx, actor, 'approve_supplier', {});
  if (!isReviewDay(input.fromDay) || !isReviewDay(input.toDay) || input.fromDay > input.toDay) throw refuse(`readAddedVendors: ${input.fromDay}..${input.toDay} is not a date range.`, 'That is not a date range.');
  return dailyReviewRepo.listAddedVendors(tx, actor.orgId, input);
}

/**
 * "I have looked at this new customer / supplier." Stored as a finding acknowledgement (`daily_new_customer:<id>` / `daily_new_supplier:<id>`), so the nightly digest and the review page agree.
 * It never changes the customer or supplier. A note is optional. The record must exist in the actor's own organisation.
 */
export async function acknowledgeAddedVendor(
  tx: Tx,
  actor: Actor,
  input: { type: 'customer' | 'supplier'; id: string; note?: string | null },
): Promise<void> {
  await authorize(tx, actor, 'approve_supplier', {});
  assertFieldRules(ADDED_VENDOR_REVIEW_RULES, { note: input.note ?? null }); // authorize first, then the note rule (T-440 S9 order)
  if (input.type !== 'customer' && input.type !== 'supplier') throw refuse('acknowledgeAddedVendor: unknown type.', 'That is neither a customer nor a supplier.');
  const found =
    input.type === 'supplier' ? await apRepo.getSupplierById(tx, actor.orgId, input.id) : await customersRepo.getById(tx, actor.orgId, input.id);
  if (!found) throw refuse(`acknowledgeAddedVendor: ${input.type} ${input.id} does not exist.`, 'That record could not be found.');
  // Idempotent: a double click, or two managers at once, leaves ONE acknowledgement (the first). The sibling acknowledgeDailyHit has no audit_log row, so none here.
  await findingsRepo.insertAcknowledgementOnce(tx, {
    orgId: actor.orgId,
    storeId: null,
    findingKey: dailyReviewRepo.addedVendorKey(input.type, input.id),
    kind: input.type === 'customer' ? 'daily_new_customer' : 'daily_new_supplier',
    note: input.note?.trim().slice(0, 500) || null,
    acknowledgedBy: actor.personId,
    expiresAt: new Date(Date.now() + 3650 * 86_400_000), // a review of a new record is kept, not re-asked
  });
}