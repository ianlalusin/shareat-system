/**
 * T-723 (migration 0330) - the only place SQL is written for the diner's order REQUESTS (`diner_order_requests`). docs/tasks/723-diner-orders.md.
 *
 * Two kinds of caller:
 *  - DINER functions (`bindParticipant`, `getOwn`, `listOwn`, `countPendingOwn`, `insertRequest`, `pacingFacts`, `refillTimingsOfStore`) run as `shareat_diner`: column grants plus two RESTRICTIVE policies that
 *    pin the role to the participant named by the transaction setting `app.diner_participant`. Every SELECT names its columns; a column read here must be granted in a migration first (the role test pins the list).
 *    `bindParticipant` MUST run first in a diner transaction: an unset setting matches no row.
 *  - STAFF functions (`expireDue`, `listPending`, `lockRequest`, `markConfirmed`, `markDeclined`, `pendingCountsByStore`) run as `shareat_app` on the POS, after the domain's authorize().
 * Every function filters by org explicitly as well as by RLS. Times are the DATABASE's clock. Nothing here authorizes and nothing here deletes.
 */
import { sql } from 'drizzle-orm';
import type { Tx } from '../client';
import type { DinerOrderRequestRow, DinerRequestKind, DinerRequestLine, DinerRequestStatus } from '../../schema/diner-orders';

type Row = Record<string, unknown>;
const rowsOf = (r: unknown): Row[] => r as Row[];

/** What a phone may read of its own request. `status` already folds in the clock: a pending row past its life reads as 'expired' (the staff side writes the real expiry). */
export interface OwnRequest {
  readonly id: string;
  readonly sessionId: string;
  readonly participantId: string;
  readonly kind: DinerRequestKind;
  readonly status: DinerRequestStatus;
  readonly lines: readonly DinerRequestLine[];
  readonly createdAt: Date;
  readonly expiresAt: Date;
  readonly decidedAt: Date | null;
  readonly declineReason: string | null;
}

const OWN_COLUMNS = sql`id, session_id, participant_id, kind,
  case when status = 'pending' and expires_at <= now() then 'expired' else status end as status,
  lines, created_at, expires_at, decided_at, decline_reason`;

const ownOf = (r: Row): OwnRequest => ({
  id: String(r.id),
  sessionId: String(r.session_id),
  participantId: String(r.participant_id),
  kind: r.kind as DinerRequestKind,
  status: r.status as DinerRequestStatus,
  lines: r.lines as DinerRequestLine[],
  createdAt: new Date(r.created_at as string | Date),
  expiresAt: new Date(r.expires_at as string | Date),
  decidedAt: r.decided_at === null ? null : new Date(r.decided_at as string | Date),
  declineReason: r.decline_reason === null ? null : String(r.decline_reason),
});

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------
// DINER (shareat_diner)
// ---------------------------------------------------------------------------------------------------------------------------------------------------------------

/** Names the participant this diner transaction acts for (transaction-scoped). The two restrictive policies read it; without it the role sees and writes no request row. */
export async function bindParticipant(tx: Tx, participantId: string): Promise<void> {
  await tx.execute(sql`select set_config('app.diner_participant', ${participantId}, true)`);
}

/** Serialises this phone's sends: the transaction holds a lock keyed on the participant until it ends, so the waiting-limit and duplicate-meat checks that follow cannot both pass on a stale count. */
export async function lockParticipant(tx: Tx, participantId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${participantId}, 0))`);
}

export async function getOwn(tx: Tx, orgId: string, id: string): Promise<OwnRequest | undefined> {
  const [r] = rowsOf(await tx.execute(sql`select ${OWN_COLUMNS} from diner_order_requests where org_id = ${orgId} and id = ${id}`));
  return r ? ownOf(r) : undefined;
}

/** The phone's own requests of its table, newest first. */
export async function listOwn(tx: Tx, orgId: string, sessionId: string, participantId: string): Promise<OwnRequest[]> {
  return rowsOf(await tx.execute(sql`select ${OWN_COLUMNS} from diner_order_requests where org_id = ${orgId} and session_id = ${sessionId} and participant_id = ${participantId} order by created_at desc, id desc limit 100`)).map(ownOf);
}

/** How many of this phone's requests are waiting (pending and still inside their life). */
export async function countPendingOwn(tx: Tx, orgId: string, participantId: string): Promise<number> {
  const [r] = rowsOf(await tx.execute(sql`select count(*)::int as n from diner_order_requests where org_id = ${orgId} and participant_id = ${participantId} and status = 'pending' and expires_at > now()`));
  return Number(r?.n ?? 0);
}

/** Inserts the request with a life of `expiryMinutes` from the database's now. A second insert of the same id writes nothing; the caller then reads the row and compares. */
export async function insertRequest(
  tx: Tx,
  a: { id: string; orgId: string; storeId: string; sessionId: string; participantId: string; kind: DinerRequestKind; lines: readonly DinerRequestLine[]; expiryMinutes: number },
): Promise<{ inserted: boolean }> {
  const rows = rowsOf(
    await tx.execute(sql`
      insert into diner_order_requests (id, org_id, store_id, session_id, participant_id, kind, lines, expires_at)
      values (${a.id}, ${a.orgId}, ${a.storeId}, ${a.sessionId}, ${a.participantId}, ${a.kind}, ${JSON.stringify(a.lines)}::jsonb, now() + make_interval(mins => ${a.expiryMinutes}))
      on conflict (id) do nothing
      returning id`),
  );
  return { inserted: rows.length > 0 };
}

export interface PacingFact {
  readonly kind: string;
  readonly menuItemId: string;
  readonly qty: number;
  readonly servedQty: number;
  readonly cancelledQty: number;
  readonly addedAtDevice: Date;
  readonly servedAtDevice: Date | null;
}

/** The package and refill lines of the table, through the view (never the lines): what the staff refill pacing reads. */
export async function pacingFacts(tx: Tx, orgId: string, sessionId: string): Promise<PacingFact[]> {
  return rowsOf(
    await tx.execute(sql`
      select kind, menu_item_id, qty, served_qty, cancelled_qty, added_at_device, served_at_device
        from diner_session_pacing where org_id = ${orgId} and session_id = ${sessionId}`),
  ).map((r) => ({
    kind: String(r.kind),
    menuItemId: String(r.menu_item_id),
    qty: Number(r.qty),
    servedQty: Number(r.served_qty),
    cancelledQty: Number(r.cancelled_qty),
    addedAtDevice: new Date(r.added_at_device as string | Date),
    servedAtDevice: r.served_at_device === null ? null : new Date(r.served_at_device as string | Date),
  }));
}

/** The store's three refill timings (the diner role holds exactly these three columns of pos_stores, besides T-721's). undefined = the store has no switch row: the domain answers the company defaults. */
export async function refillTimingsOfStore(tx: Tx, orgId: string, storeId: string): Promise<{ cooldownSeconds: number; kitchenMinutes: number; firstServingMinutes: number } | undefined> {
  const [r] = rowsOf(await tx.execute(sql`select refill_cooldown_seconds, refill_kitchen_minutes, refill_first_serving_minutes from pos_stores where org_id = ${orgId} and store_id = ${storeId}`));
  return r ? { cooldownSeconds: Number(r.refill_cooldown_seconds), kitchenMinutes: Number(r.refill_kitchen_minutes), firstServingMinutes: Number(r.refill_first_serving_minutes) } : undefined;
}

export async function dbNow(tx: Tx): Promise<Date> {
  const [r] = rowsOf(await tx.execute(sql`select now() as n`));
  return new Date(r!.n as string | Date);
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------
// STAFF (shareat_app)
// ---------------------------------------------------------------------------------------------------------------------------------------------------------------

/** Expires the store's pending requests that ran out of life or whose table is no longer open. Returns how many. A second run changes nothing. */
export async function expireDue(tx: Tx, orgId: string, storeId: string): Promise<number> {
  const rows = rowsOf(
    await tx.execute(sql`
      update diner_order_requests r set status = 'expired', decided_at = now()
       where r.org_id = ${orgId} and r.store_id = ${storeId} and r.status = 'pending'
         and (r.expires_at <= now() or exists (select 1 from table_sessions s where s.store_id = r.store_id and s.id = r.session_id and s.status <> 'open'))
      returning r.id`),
  );
  return rows.length;
}

export interface QueuedRequest {
  readonly id: string;
  readonly storeId: string;
  readonly sessionId: string;
  readonly participantId: string;
  readonly kind: DinerRequestKind;
  readonly lines: readonly DinerRequestLine[];
  readonly createdAt: Date;
  readonly expiresAt: Date;
  readonly standNumber: number | null;
  readonly standName: string | null;
}

/** The store's pending requests, oldest first (the order to serve them), with the table they came from. Optionally one table only. */
export async function listPending(tx: Tx, orgId: string, storeId: string, sessionId?: string): Promise<QueuedRequest[]> {
  return rowsOf(
    await tx.execute(sql`
      select r.id, r.store_id, r.session_id, r.participant_id, r.kind, r.lines, r.created_at, r.expires_at, st.number as stand_number, st.name as stand_name
        from diner_order_requests r
        join table_sessions s on s.store_id = r.store_id and s.id = r.session_id
        left join pos_stands st on st.id = s.stand_id
       where r.org_id = ${orgId} and r.store_id = ${storeId} and r.status = 'pending' and r.expires_at > now() and s.status = 'open'
         ${sessionId ? sql`and r.session_id = ${sessionId}` : sql``}
       order by r.created_at, r.id`),
  ).map((r) => ({
    id: String(r.id),
    storeId: String(r.store_id),
    sessionId: String(r.session_id),
    participantId: String(r.participant_id),
    kind: r.kind as DinerRequestKind,
    lines: r.lines as DinerRequestLine[],
    createdAt: new Date(r.created_at as string | Date),
    expiresAt: new Date(r.expires_at as string | Date),
    standNumber: r.stand_number === null || r.stand_number === undefined ? null : Number(r.stand_number),
    standName: r.stand_name === null || r.stand_name === undefined ? null : String(r.stand_name),
  }));
}

/** The request row, locked for the decision. */
export async function lockRequest(tx: Tx, orgId: string, storeId: string, id: string): Promise<DinerOrderRequestRow | undefined> {
  const [r] = rowsOf(
    await tx.execute(sql`
      select id, org_id, store_id, session_id, participant_id, kind, status, lines, created_at, expires_at, decided_by, decided_at, decline_reason, confirmed_line_ids,
             (expires_at <= now()) as past_life
        from diner_order_requests where org_id = ${orgId} and store_id = ${storeId} and id = ${id} for update`),
  );
  if (!r) return undefined;
  return {
    id: String(r.id),
    orgId: String(r.org_id),
    storeId: String(r.store_id),
    sessionId: String(r.session_id),
    participantId: String(r.participant_id),
    kind: r.kind as DinerRequestKind,
    status: (r.status === 'pending' && r.past_life === true ? 'expired' : r.status) as DinerRequestStatus,
    lines: r.lines as DinerRequestLine[],
    createdAt: new Date(r.created_at as string | Date),
    expiresAt: new Date(r.expires_at as string | Date),
    decidedBy: r.decided_by === null ? null : String(r.decided_by),
    decidedAt: r.decided_at === null ? null : new Date(r.decided_at as string | Date),
    declineReason: r.decline_reason === null ? null : String(r.decline_reason),
    confirmedLineIds: (r.confirmed_line_ids as string[] | null) ?? null,
  };
}

/** Pending -> confirmed with the line ids that were written. Returns false when the row was no longer pending (never overwrites a decision). */
export async function markConfirmed(tx: Tx, orgId: string, id: string, a: { decidedBy: string; lineIds: readonly string[] }): Promise<boolean> {
  const rows = rowsOf(
    await tx.execute(sql`update diner_order_requests set status = 'confirmed', decided_by = ${a.decidedBy}, decided_at = now(), confirmed_line_ids = ${`{${a.lineIds.join(',')}}`}::uuid[]
       where org_id = ${orgId} and id = ${id} and status = 'pending' returning id`),
  );
  return rows.length > 0;
}

export async function markDeclined(tx: Tx, orgId: string, id: string, a: { decidedBy: string; reason: string }): Promise<boolean> {
  const rows = rowsOf(
    await tx.execute(sql`update diner_order_requests set status = 'declined', decided_by = ${a.decidedBy}, decided_at = now(), decline_reason = ${a.reason}
       where org_id = ${orgId} and id = ${id} and status = 'pending' returning id`),
  );
  return rows.length > 0;
}

/** Pending, in-life counts per open table of a store (the floor badge). */
export async function pendingCountsBySession(tx: Tx, orgId: string, storeId: string): Promise<Map<string, number>> {
  const rows = rowsOf(
    await tx.execute(sql`
      select r.session_id, count(*)::int as n from diner_order_requests r
        join table_sessions s on s.store_id = r.store_id and s.id = r.session_id
       where r.org_id = ${orgId} and r.store_id = ${storeId} and r.status = 'pending' and r.expires_at > now() and s.status = 'open'
       group by r.session_id`),
  );
  return new Map(rows.map((r) => [String(r.session_id), Number(r.n)]));
}

/** Lightweight change fingerprint for pending phone orders at open tables (piggybacked on `/api/pos/state`). */
export async function pendingSignal(tx: Tx, orgId: string, storeId: string): Promise<string> {
  const [row] = rowsOf(
    await tx.execute(sql`
      select count(*)::int as n, coalesce(max(r.created_at)::text, '') as max_c
        from diner_order_requests r
        join table_sessions s on s.store_id = r.store_id and s.id = r.session_id
       where r.org_id = ${orgId} and r.store_id = ${storeId} and r.status = 'pending' and r.expires_at > now() and s.status = 'open'`),
  );
  return `${Number(row?.n ?? 0)}:${String(row?.max_c ?? '')}`;
}
