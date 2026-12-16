/**
 * T-731 - diner feedback: one per phone per table visit. docs/tasks/731-diner-feedback.md rulings 1-6.
 *
 * DINER side (`submitDinerFeedback`, `getDinerFeedbackState`): runs as the NOLOGIN role `shareat_diner` (column grants only). The participant must be un-revoked and belong to the session; the
 * store's diner app must be on; the table must be open, or closed no longer ago than the rule `customer.feedback_hours_after_close` (the closing moment is read under the SYSTEM principal: the
 * diner role has no grant on sales receipts). A second send from the same phone is refused in plain words (the database's partial unique index decides a race). The stars, the alert line and the
 * Google link all come from business rules and the store's own record - never from a constant here.
 *
 * STAFF side: `listFeedbackAlerts` and `acknowledgeFeedbackAlert` (the POS Feedback tab, `manage_diner_feedback`); `listFeedback` (the ERP report, `manage_customer_app`); `setStoreReviewLink`
 * (Settings > Customer app, `manage_customer_app`). Each authorizes at the store FIRST, then judges the input, then writes and audits in the same transaction.
 */
import { authorize, type Actor } from '@shareat/auth';
import { auditLogRepo, dinerFeedbackRepo, dinerJoinRepo, posStoreModeRepo, withDinerPrincipal, withSystemOrgPrincipal, type Tx } from '@shareat/db';
import { toBusinessDate } from '@shareat/core/datetime';
import { loadRuleBook } from '../business-rules/rules';
import { standLabel } from '../pos/stand-label';
import { uuidInput } from '../pos/shared';
import { gone, refuse } from '../shared/refusal';
import { DINER_FEEDBACK_NAME_MAX, DINER_FEEDBACK_SUGGESTION_MAX } from './constants';
import { parseHttpsLink } from './links';
import { DinerRefusal, dinerRefusal } from './refusal';
import { dinerAppOnForStore } from './switches';

export interface DinerFeedbackWho {
  readonly orgId: string;
  readonly sessionId: string;
  readonly participantId: string;
}

export interface DinerFeedbackOutcome {
  /** The rating was at or under `customer.feedback_alert_max_stars`: a manager is told on the POS. */
  readonly managerAlerted: boolean;
  /** Set only when the stars reach `customer.google_review_min_stars` AND the store has a link. */
  readonly googleReviewUrl: string | null;
}

export interface DinerFeedbackState {
  readonly sent: boolean;
  readonly rating: number | null;
  readonly outcome: DinerFeedbackOutcome | null;
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------
// Input judging (pure)
// ---------------------------------------------------------------------------------------------------------------------------------------------------------------

const bad = (detail: string, sentence: string): DinerRefusal => new DinerRefusal('DINER_FEEDBACK_BAD', `DINER_FEEDBACK_BAD: ${detail}`, sentence);

/** Tags and control characters out, whitespace trimmed; the empty string is "nothing typed" (null). Diner text is plain text and is escaped again on every render. */
export function cleanDinerText(raw: unknown, max: number, what: string): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') throw bad(`${what} is not text`, `Please check your ${what} and try again.`);
  const t = raw
    .replace(/<[^>]*>/g, '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .trim();
  if (t.length === 0) return null;
  if ([...t].length > max) throw bad(`${what} longer than ${max}`, `Please keep your ${what} under ${max} letters.`);
  return t;
}

/** The stars: a whole number 1 to 5. */
export function feedbackRating(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1 || raw > 5) throw bad('rating not 1-5', 'Please choose 1 to 5 stars.');
  return raw;
}

/** The thank-you's two answers, from the rating, the rules and the store's link. */
export function outcomeOf(rating: number, rules: { alertMaxStars: number; googleMinStars: number }, link: string | null): DinerFeedbackOutcome {
  return { managerAlerted: rating <= rules.alertMaxStars, googleReviewUrl: link !== null && rating >= rules.googleMinStars ? link : null };
}

async function readFeedbackRules(tx: Tx, orgId: string, onDate: string = toBusinessDate()) {
  const book = await loadRuleBook(tx, orgId, ['customer.google_review_min_stars', 'customer.feedback_alert_max_stars', 'customer.feedback_hours_after_close']);
  return {
    googleMinStars: book.valueOn('customer.google_review_min_stars', onDate).count(),
    alertMaxStars: book.valueOn('customer.feedback_alert_max_stars', onDate).count(),
    hoursAfterClose: book.valueOn('customer.feedback_hours_after_close', onDate).hours(),
  };
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------
// DINER
// ---------------------------------------------------------------------------------------------------------------------------------------------------------------

/** The participant and the table, judged. Any failure is DINER_ENDED (the phone goes back to the join screen) except an off switch (DINER_OFF). */
async function seatOf(tx: Tx, who: DinerFeedbackWho) {
  const p = await dinerJoinRepo.getParticipant(tx, who.orgId, who.participantId);
  if (p && p.purged) throw dinerRefusal('DINER_FEEDBACK_CLOSED', 'feedback: participant purged (visit ended long ago)');
  if (!p || p.revoked || p.sessionId !== who.sessionId) throw dinerRefusal('DINER_ENDED', 'feedback: participant revoked or not of this table');
  const session = await dinerFeedbackRepo.getSessionForFeedback(tx, who.orgId, who.sessionId);
  if (!session || session.mode !== 'dine_in') throw dinerRefusal('DINER_ENDED', 'feedback: not a dine-in table');
  const store = await dinerJoinRepo.getStoreForDiner(tx, who.orgId, session.storeId);
  if (!store || !(await dinerAppOnForStore(tx, who.orgId, store))) throw dinerRefusal('DINER_OFF', 'feedback: customer app, store switch or pos switch off');
  return { storeId: session.storeId, status: session.status };
}

/** File this phone's feedback for the visit. Throws a `DinerRefusal` whose `userMessage` is the one sentence the diner reads. */
export async function submitDinerFeedback(who: DinerFeedbackWho, input: { rating: unknown; suggestion?: unknown; name?: unknown }): Promise<DinerFeedbackOutcome> {
  const rating = feedbackRating(input.rating);
  const suggestion = cleanDinerText(input.suggestion, DINER_FEEDBACK_SUGGESTION_MAX, 'comment');
  const name = cleanDinerText(input.name, DINER_FEEDBACK_NAME_MAX, 'name');

  const before = await withDinerPrincipal(who.orgId, async (tx) => {
    const seat = await seatOf(tx, who);
    const rules = await readFeedbackRules(tx, who.orgId);
    if (await dinerFeedbackRepo.getOwnFeedback(tx, who.orgId, who.sessionId, who.participantId)) throw dinerRefusal('DINER_FEEDBACK_SENT', 'feedback: already sent by this device');
    return { ...seat, rules, link: await dinerFeedbackRepo.getStoreReviewLink(tx, who.orgId, seat.storeId) };
  });

  if (before.status !== 'open') {
    const ago = await withSystemOrgPrincipal(who.orgId, (tx) => dinerFeedbackRepo.sessionClosedAgoSeconds(tx, who.orgId, before.storeId, who.sessionId));
    // null = closed but no closing moment on record yet (paid offline, receipt not synced): inside the window.
    if (ago !== null && ago > before.rules.hoursAfterClose * 3600) throw dinerRefusal('DINER_FEEDBACK_CLOSED', 'feedback: table closed longer ago than the window');
  }

  const alert = rating <= before.rules.alertMaxStars;
  const id = await withDinerPrincipal(who.orgId, (tx) =>
    dinerFeedbackRepo.insertFeedback(tx, { orgId: who.orgId, storeId: before.storeId, sessionId: who.sessionId, participantId: who.participantId, rating, suggestion, name, alert }),
  );
  if (id === null) throw dinerRefusal('DINER_FEEDBACK_SENT', 'feedback: lost the race to this device\'s other tap');
  return outcomeOf(rating, before.rules, before.link);
}

/** "Already sent?" for a phone that reloads: the stars it gave and what the thank-you offers. */
export async function getDinerFeedbackState(who: DinerFeedbackWho): Promise<DinerFeedbackState> {
  return withDinerPrincipal(who.orgId, async (tx) => {
    const seat = await seatOf(tx, who);
    const own = await dinerFeedbackRepo.getOwnFeedback(tx, who.orgId, who.sessionId, who.participantId);
    if (!own) return { sent: false, rating: null, outcome: null };
    const rules = await readFeedbackRules(tx, who.orgId);
    return { sent: true, rating: own.rating, outcome: outcomeOf(own.rating, rules, await dinerFeedbackRepo.getStoreReviewLink(tx, who.orgId, seat.storeId)) };
  });
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------
// STAFF
// ---------------------------------------------------------------------------------------------------------------------------------------------------------------

export interface FeedbackView {
  readonly id: string;
  readonly storeId: string;
  readonly storeName: string;
  readonly createdAt: Date;
  readonly day: string;
  readonly tableLabel: string;
  readonly rating: number;
  readonly suggestion: string | null;
  readonly name: string | null;
  readonly alert: boolean;
  readonly acknowledgedAt: Date | null;
  readonly acknowledgedByName: string | null;
}

const viewOf = (r: dinerFeedbackRepo.FeedbackRow): FeedbackView => ({
  id: r.id,
  storeId: r.storeId,
  storeName: r.storeName,
  createdAt: r.createdAt,
  day: r.manilaDay,
  tableLabel: standLabel({ number: r.tableNumber ?? undefined, name: r.tableName }),
  rating: r.rating,
  suggestion: r.suggestion,
  name: r.name,
  alert: r.alert,
  acknowledgedAt: r.acknowledgedAt,
  acknowledgedByName: r.acknowledgedByName,
});

/** How many alerts nobody has acknowledged at the store (the POS badge). Gated by `manage_diner_feedback` at the store. A COUNT, not the rows. */
export async function countFeedbackAlerts(tx: Tx, actor: Actor, input: { storeId: unknown }): Promise<{ count: number }> {
  const storeId = uuidInput(input.storeId, 'That store');
  await authorize(tx, actor, 'manage_diner_feedback', { storeId });
  return { count: await dinerFeedbackRepo.countOpenAlerts(tx, actor.orgId, storeId) };
}

/** The store's feedback alerts nobody has acknowledged yet, longest-waiting first. Gated by `manage_diner_feedback` at the store. */
export async function listFeedbackAlerts(tx: Tx, actor: Actor, input: { storeId: unknown }): Promise<{ alerts: FeedbackView[]; count: number }> {
  const storeId = uuidInput(input.storeId, 'That store');
  await authorize(tx, actor, 'manage_diner_feedback', { storeId });
  const alerts = (await dinerFeedbackRepo.listOpenAlerts(tx, actor.orgId, storeId)).map(viewOf);
  return { alerts, count: alerts.length };
}

/** A manager acknowledges one alert. A repeat writes nothing. Audited with the stars and table, never the diner's words or name. */
export async function acknowledgeFeedbackAlert(tx: Tx, actor: Actor, input: { storeId: unknown; feedbackId: unknown }): Promise<{ outcome: 'acknowledged' | 'unchanged' }> {
  const storeId = uuidInput(input.storeId, 'That store');
  await authorize(tx, actor, 'manage_diner_feedback', { storeId });
  const feedbackId = uuidInput(input.feedbackId, 'That feedback');
  const row = await dinerFeedbackRepo.getForStoreForUpdate(tx, actor.orgId, storeId, feedbackId);
  if (!row) throw gone(`diner feedback ${feedbackId} is not at store ${storeId}`, 'feedback');
  if (!row.alert) throw refuse('diner feedback: not an alert', 'That feedback is not an alert, so there is nothing to acknowledge.');
  if (row.acknowledged) return { outcome: 'unchanged' };
  await dinerFeedbackRepo.acknowledge(tx, actor.orgId, feedbackId, actor.personId);
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'diner_feedback.alert_acknowledged',
    storeId,
    entityId: feedbackId,
    before: { acknowledged: false },
    after: { acknowledged: true },
    source: 'web',
  });
  return { outcome: 'acknowledged' };
}

/** The most rows one report page shows, and the most days one report spans. */
export const FEEDBACK_REPORT_ROWS = 500;
export const FEEDBACK_REPORT_MAX_DAYS = 366;

const DAY = /^\d{4}-\d{2}-\d{2}$/;
function dayOf(raw: unknown, what: string): string {
  const t = typeof raw === 'string' ? raw.trim() : '';
  const [y = 0, m = 0, d = 0] = DAY.test(t) ? t.split('-').map(Number) : [];
  const probe = new Date(Date.UTC(y, m - 1, d));
  const ok = DAY.test(t) && probe.getUTCFullYear() === y && probe.getUTCMonth() === m - 1 && probe.getUTCDate() === d;
  if (!ok) throw refuse(`feedback report: ${what} is not a date`, `Choose a valid ${what} date.`);
  return t;
}

export interface FeedbackReport {
  readonly rows: FeedbackView[];
  /** True when the filter matched more rows than `FEEDBACK_REPORT_ROWS` (the table shows the newest; the CSV is capped the same). */
  readonly truncated: boolean;
  readonly total: number;
  readonly average: number | null;
  /** Count per star, 5 down to 1, zero-filled. */
  readonly byStar: { rating: number; count: number }[];
}

/** The ERP report. Each store is authorized with `manage_customer_app`; a star filter is a list of 1-5. */
export async function listFeedback(tx: Tx, actor: Actor, input: { storeIds: readonly unknown[]; fromDay: unknown; toDay: unknown; stars?: readonly unknown[] }): Promise<FeedbackReport> {
  const storeIds = [...new Set(input.storeIds.map((s) => uuidInput(s, 'That store')))];
  if (storeIds.length === 0) throw refuse('feedback report: no store', 'Choose a store.');
  for (const storeId of storeIds) await authorize(tx, actor, 'manage_customer_app', { storeId });
  const fromDay = dayOf(input.fromDay, 'from');
  const toDay = dayOf(input.toDay, 'to');
  if (fromDay.localeCompare(toDay) > 0) throw refuse('feedback report: from after to', 'The from date must be on or before the to date.');
  if ((Date.parse(`${toDay}T00:00:00Z`) - Date.parse(`${fromDay}T00:00:00Z`)) / 86_400_000 >= FEEDBACK_REPORT_MAX_DAYS) throw refuse('feedback report: range too long', `Choose at most ${FEEDBACK_REPORT_MAX_DAYS} days at a time.`);
  const stars = [...new Set((input.stars ?? []).map((s) => feedbackRating(s)))].sort();
  const filter = { storeIds, fromDay, toDay, stars };
  const rows = await dinerFeedbackRepo.listFeedback(tx, actor.orgId, filter, FEEDBACK_REPORT_ROWS + 1);
  const sum = await dinerFeedbackRepo.summarise(tx, actor.orgId, filter);
  const byStar = [5, 4, 3, 2, 1].map((rating) => ({ rating, count: sum.byStar.find((b) => b.rating === rating)?.count ?? 0 }));
  return { rows: rows.slice(0, FEEDBACK_REPORT_ROWS).map(viewOf), truncated: rows.length > FEEDBACK_REPORT_ROWS, total: sum.total, average: sum.average, byStar };
}

/** The store's Google review link: https only, at most 500 characters; blank clears it. A repeat writes nothing. */
export async function setStoreReviewLink(tx: Tx, actor: Actor, input: { storeId: unknown; url: unknown }): Promise<{ outcome: 'changed' | 'unchanged'; url: string | null }> {
  const storeId = uuidInput(input.storeId, 'That store');
  await authorize(tx, actor, 'manage_customer_app', { storeId });
  const raw = typeof input.url === 'string' ? input.url.trim() : '';
  const url = raw === '' ? null : parseHttpsLink(raw);
  if (raw !== '' && url === null) throw refuse('diner review link: not https or too long', 'The Google review link must start with https:// and be at most 500 characters.');
  const { row } = await posStoreModeRepo.ensureOffRow(tx, { orgId: actor.orgId, storeId, changedBy: actor.personId });
  if (row.googleReviewUrl === url) return { outcome: 'unchanged', url };
  await posStoreModeRepo.setGoogleReviewUrl(tx, actor.orgId, storeId, { url, changedBy: actor.personId });
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'diner_app.review_link_set',
    storeId,
    entityId: row.id,
    before: { url: row.googleReviewUrl },
    after: { url },
    source: 'web',
  });
  return { outcome: 'changed', url };
}
