/**
 * T-731 (migration 0331) - the only place SQL is written for `diner_feedback`. docs/tasks/731-diner-feedback.md.
 *
 * Three kinds of caller. DINER functions (`getSessionForFeedback`, `getOwnFeedback`, `insertFeedback`, `getStoreReviewLink`) run as `shareat_diner`, which holds COLUMN grants only: every SELECT names
 * its columns and never touches `suggestion` or `name`. SYSTEM (`sessionClosedAgo`) runs under the system principal because the diner role has no grant on sales receipts. STAFF functions (the alert list,
 * acknowledge, the report reads) run as `shareat_app`. Every function filters by org explicitly as well as by RLS. Times are the DATABASE's clock. No function deletes.
 */
import { sql } from 'drizzle-orm';
import type { Tx } from '../client';
import { sessionClosedAtSql } from './diner-join';

type Row = Record<string, unknown>;
const rowsOf = (r: unknown): Row[] => r as Row[];
const iso = (v: unknown): Date => new Date(v as string | Date);

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------
// DINER (shareat_diner; column grants only)
// ---------------------------------------------------------------------------------------------------------------------------------------------------------------

export interface FeedbackSessionRow {
  readonly storeId: string;
  readonly status: string;
  readonly mode: string;
}

/** The table session a participant belongs to (status and mode only; the diner role has no other column). */
export async function getSessionForFeedback(tx: Tx, orgId: string, sessionId: string): Promise<FeedbackSessionRow | undefined> {
  const [r] = rowsOf(await tx.execute(sql`select store_id, status, mode from table_sessions where org_id = ${orgId} and id = ${sessionId} limit 1`));
  return r ? { storeId: String(r.store_id), status: String(r.status), mode: String(r.mode) } : undefined;
}

export interface OwnFeedback {
  readonly id: string;
  readonly rating: number;
}

/** The feedback this participant already sent for the session, or undefined. */
export async function getOwnFeedback(tx: Tx, orgId: string, sessionId: string, participantId: string): Promise<OwnFeedback | undefined> {
  const [r] = rowsOf(await tx.execute(sql`select id, rating from diner_feedback where org_id = ${orgId} and session_id = ${sessionId} and participant_id = ${participantId} limit 1`));
  return r ? { id: String(r.id), rating: Number(r.rating) } : undefined;
}

/** The store's Google review link (null when none is set). */
export async function getStoreReviewLink(tx: Tx, orgId: string, storeId: string): Promise<string | null> {
  const [r] = rowsOf(await tx.execute(sql`select google_review_url from pos_stores where org_id = ${orgId} and store_id = ${storeId} limit 1`));
  return r && typeof r.google_review_url === 'string' ? r.google_review_url : null;
}

/**
 * Files the feedback. Returns its id, or null when this participant already sent one for the session (the partial unique index `diner_feedback_one_per_device_key`; a race between two taps
 * of the same phone loses here, not in the application). The restrictive insert policy refuses a row for a table the participant never joined (42501).
 */
export async function insertFeedback(
  tx: Tx,
  a: { orgId: string; storeId: string; sessionId: string; participantId: string; rating: number; suggestion: string | null; name: string | null; alert: boolean },
): Promise<string | null> {
  const [r] = rowsOf(
    await tx.execute(sql`
      insert into diner_feedback (org_id, store_id, session_id, participant_id, rating, suggestion, name, alert)
      values (${a.orgId}, ${a.storeId}, ${a.sessionId}, ${a.participantId}, ${a.rating}, ${a.suggestion}, ${a.name}, ${a.alert})
      on conflict (session_id, participant_id) where participant_id is not null do nothing
      returning id`),
  );
  return r ? String(r.id) : null;
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------
// SYSTEM (the closed-table window)
// ---------------------------------------------------------------------------------------------------------------------------------------------------------------

/**
 * How many seconds ago the table closed, by the database's clock: when it was voided, else when its sales receipt arrived (the same two moments the participant purge uses). Null when the table is
 * still open or no closing moment is on record.
 */
export async function sessionClosedAgoSeconds(tx: Tx, orgId: string, storeId: string, sessionId: string): Promise<number | null> {
  const [r] = rowsOf(
    await tx.execute(sql`
      select greatest(0, extract(epoch from (now() - ${sessionClosedAtSql})))::float8 as ago
        from table_sessions s where s.org_id = ${orgId} and s.store_id = ${storeId} and s.id = ${sessionId} and s.status <> 'open' limit 1`),
  );
  return r && r.ago !== null && r.ago !== undefined ? Number(r.ago) : null;
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------
// STAFF (shareat_app)
// ---------------------------------------------------------------------------------------------------------------------------------------------------------------

export interface FeedbackRow {
  readonly id: string;
  readonly storeId: string;
  readonly storeName: string;
  readonly createdAt: Date;
  readonly manilaDay: string;
  readonly tableNumber: number | null;
  readonly tableName: string | null;
  readonly rating: number;
  readonly suggestion: string | null;
  readonly name: string | null;
  readonly alert: boolean;
  readonly acknowledgedAt: Date | null;
  readonly acknowledgedByName: string | null;
}

const feedbackOf = (r: Row): FeedbackRow => ({
  id: String(r.id),
  storeId: String(r.store_id),
  storeName: String(r.store_name),
  createdAt: iso(r.created_at),
  manilaDay: String(r.manila_day).slice(0, 10),
  tableNumber: r.stand_number === null || r.stand_number === undefined ? null : Number(r.stand_number),
  tableName: r.stand_name === null || r.stand_name === undefined ? null : String(r.stand_name),
  rating: Number(r.rating),
  suggestion: r.suggestion === null ? null : String(r.suggestion),
  name: r.name === null ? null : String(r.name),
  alert: r.alert === true,
  acknowledgedAt: r.alert_acknowledged_at === null || r.alert_acknowledged_at === undefined ? null : iso(r.alert_acknowledged_at),
  acknowledgedByName: r.ack_name === null || r.ack_name === undefined ? null : String(r.ack_name),
});

const SELECT_FEEDBACK = sql`
  select f.id, f.store_id, st.name as store_name, f.created_at, f.manila_day::text as manila_day, sd.number as stand_number, sd.name as stand_name,
         f.rating, f.suggestion, f.name, f.alert, f.alert_acknowledged_at, ap.display_name as ack_name
    from diner_feedback f
    join stores st on st.id = f.store_id and st.org_id = f.org_id
    join table_sessions ts on ts.store_id = f.store_id and ts.id = f.session_id
    left join pos_stands sd on sd.store_id = ts.store_id and sd.id = ts.stand_id
    left join persons ap on ap.org_id = f.org_id and ap.id = f.alert_acknowledged_by`;

/** How many UNACKNOWLEDGED alerts the store has (the POS badge: a count, never the rows). */
export async function countOpenAlerts(tx: Tx, orgId: string, storeId: string): Promise<number> {
  const [r] = rowsOf(await tx.execute(sql`select count(*)::int as n from diner_feedback where org_id = ${orgId} and store_id = ${storeId} and alert and alert_acknowledged_at is null`));
  return Number(r?.n ?? 0);
}

/** The store's UNACKNOWLEDGED alerts, oldest first (the one waiting longest is first). */
export async function listOpenAlerts(tx: Tx, orgId: string, storeId: string): Promise<FeedbackRow[]> {
  return rowsOf(
    await tx.execute(sql`${SELECT_FEEDBACK} where f.org_id = ${orgId} and f.store_id = ${storeId} and f.alert and f.alert_acknowledged_at is null order by f.created_at, f.id limit 200`),
  ).map(feedbackOf);
}

/** One feedback of the store, locked FOR UPDATE (acknowledging decides on the current row). */
export async function getForStoreForUpdate(tx: Tx, orgId: string, storeId: string, id: string): Promise<{ id: string; alert: boolean; acknowledged: boolean } | undefined> {
  const [r] = rowsOf(
    await tx.execute(sql`select id, alert, alert_acknowledged_at is not null as acknowledged from diner_feedback where org_id = ${orgId} and store_id = ${storeId} and id = ${id} for update`),
  );
  return r ? { id: String(r.id), alert: r.alert === true, acknowledged: r.acknowledged === true } : undefined;
}

export async function acknowledge(tx: Tx, orgId: string, id: string, by: string): Promise<void> {
  await tx.execute(sql`update diner_feedback set alert_acknowledged_by = ${by}, alert_acknowledged_at = now() where org_id = ${orgId} and id = ${id} and alert and alert_acknowledged_at is null`);
}

export interface FeedbackFilter {
  /** The stores the caller may read (the domain passes the list it authorized). */
  readonly storeIds: readonly string[];
  readonly fromDay: string;
  readonly toDay: string;
  /** Empty = every star. */
  readonly stars: readonly number[];
}

const whereOf = (orgId: string, f: FeedbackFilter) => {
  const stores = sql.join(f.storeIds.map((i) => sql`${i}::uuid`), sql`, `);
  const stars = f.stars.length > 0 ? sql` and f.rating in (${sql.join(f.stars.map((n) => sql`${n}::int`), sql`, `)})` : sql``;
  return sql`where f.org_id = ${orgId} and f.store_id in (${stores}) and f.manila_day between ${f.fromDay}::date and ${f.toDay}::date${stars}`;
};

/** Newest first. `limit` is the caller's cap; the domain asks for one more than it shows to know there is more. */
export async function listFeedback(tx: Tx, orgId: string, f: FeedbackFilter, limit: number): Promise<FeedbackRow[]> {
  if (f.storeIds.length === 0) return [];
  return rowsOf(await tx.execute(sql`${SELECT_FEEDBACK} ${whereOf(orgId, f)} order by f.created_at desc, f.id desc limit ${limit}`)).map(feedbackOf);
}

export interface StarCount {
  readonly rating: number;
  readonly count: number;
}

/** Count per star over the whole filter (not only the page shown), and the average. */
export async function summarise(tx: Tx, orgId: string, f: FeedbackFilter): Promise<{ byStar: StarCount[]; total: number; average: number | null }> {
  if (f.storeIds.length === 0) return { byStar: [], total: 0, average: null };
  const rows = rowsOf(await tx.execute(sql`select f.rating, count(*)::int as n from diner_feedback f ${whereOf(orgId, f)} group by f.rating order by f.rating`));
  const byStar = rows.map((r) => ({ rating: Number(r.rating), count: Number(r.n) }));
  const total = byStar.reduce((s, x) => s + x.count, 0);
  const weighted = byStar.reduce((s, x) => s + x.count * x.rating, 0);
  return { byStar, total, average: total === 0 ? null : weighted / total };
}

/** Privacy (T-731 rule 6): the feedback of purged participants loses its participant link. Called by the participant purge in the same statement set. Returns how many. */
export async function unlinkPurgedParticipants(tx: Tx, orgId: string): Promise<number> {
  const rows = rowsOf(
    await tx.execute(sql`
      update diner_feedback f set participant_id = null
       where f.org_id = ${orgId} and f.participant_id is not null
         and exists (select 1 from diner_participants p where p.id = f.participant_id and p.session_id = f.session_id and p.purged_at is not null)
      returning f.id`),
  );
  return rows.length;
}
