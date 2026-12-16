/**
 * T-721 (migration 0323) - the only place SQL is written for the diner table join: `diner_join_codes` and `diner_participants`.
 * docs/tasks/721-diner-table-join.md.
 *
 * Two kinds of caller. STAFF functions (issue, re-issue, purge) run as `shareat_app`. DINER functions (the `find*`, `count*`, `insertParticipant`, `touchIp` group) run as
 * `shareat_diner`, which holds column grants only (migration 0323): so every SELECT below names its columns and joins nothing the role cannot read. A new column read here
 * must be granted in a migration first, or PostgreSQL answers 42501 (the role test pins the grant list exactly).
 * Every function filters by org explicitly as well as by RLS. Times are the DATABASE's clock (`now()`), never the process clock. No function deletes.
 */
import { and, eq, sql } from 'drizzle-orm';
import type { Tx } from '../client';
import { dinerJoinCodes, dinerParticipants, type DinerCodeEndReason } from '../../schema/diner-join';

type Row = Record<string, unknown>;
const rowsOf = (r: unknown): Row[] => r as Row[];

export interface LiveCodeRow {
  readonly id: string;
  readonly orgId: string;
  readonly storeId: string;
  readonly sessionId: string;
  readonly code: string;
  readonly version: number;
  readonly expiresAt: Date;
  /** The database says the code is still inside its life (`expires_at > now()`). */
  readonly inLife: boolean;
}

const liveCodeOf = (r: Row): LiveCodeRow => ({
  id: String(r.id),
  orgId: String(r.org_id),
  storeId: String(r.store_id),
  sessionId: String(r.session_id),
  code: String(r.code),
  version: Number(r.version),
  expiresAt: new Date(r.expires_at as string | Date),
  inLife: r.in_life === true,
});

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------
// STAFF (shareat_app)
// ---------------------------------------------------------------------------------------------------------------------------------------------------------------

/** Ends every live code of the org whose life is over or whose table is no longer open, so its (org, code) is free again. Returns how many were ended. */
export async function endDeadCodes(tx: Tx, orgId: string): Promise<number> {
  const closed = rowsOf(
    await tx.execute(sql`
      update diner_join_codes c set ended_at = now(), end_reason = 'session_closed'
       where c.org_id = ${orgId} and c.ended_at is null
         and exists (select 1 from table_sessions s where s.store_id = c.store_id and s.id = c.session_id and s.status <> 'open')
      returning c.id`),
  );
  const expired = rowsOf(
    await tx.execute(sql`
      update diner_join_codes set ended_at = now(), end_reason = 'expired'
       where org_id = ${orgId} and ended_at is null and expires_at <= now()
      returning id`),
  );
  return closed.length + expired.length;
}

/** The session's live code (any age), or undefined. */
export async function getLiveCodeOfSession(tx: Tx, orgId: string, sessionId: string): Promise<LiveCodeRow | undefined> {
  const [r] = rowsOf(
    await tx.execute(sql`
      select id, org_id, store_id, session_id, code, version, expires_at, (expires_at > now()) as in_life
        from diner_join_codes where org_id = ${orgId} and session_id = ${sessionId} and ended_at is null limit 1`),
  );
  return r ? liveCodeOf(r) : undefined;
}

export async function maxVersionOfSession(tx: Tx, orgId: string, sessionId: string): Promise<number> {
  const [r] = rowsOf(await tx.execute(sql`select coalesce(max(version), 0)::int as v from diner_join_codes where org_id = ${orgId} and session_id = ${sessionId}`));
  return Number(r?.v ?? 0);
}

/** Inserts a live code. Its life is `lifeHours` from the database's now. A duplicate live (org, code) raises the unique violation `diner_join_codes_live_code_key`: the caller retries with another code. */
export async function insertCode(
  tx: Tx,
  a: { orgId: string; storeId: string; sessionId: string; code: string; version: number; issuedBy: string; issuedOnPairingId: string | null; lifeHours: number },
): Promise<LiveCodeRow> {
  const [r] = rowsOf(
    await tx.execute(sql`
      insert into diner_join_codes (org_id, store_id, session_id, code, version, issued_by, issued_on_pairing_id, expires_at)
      values (${a.orgId}, ${a.storeId}, ${a.sessionId}, ${a.code}, ${a.version}, ${a.issuedBy}, ${a.issuedOnPairingId}, now() + make_interval(hours => ${a.lifeHours}))
      returning id, org_id, store_id, session_id, code, version, expires_at, true as in_life`),
  );
  return liveCodeOf(r!);
}

export async function endCode(tx: Tx, orgId: string, id: string, reason: DinerCodeEndReason): Promise<void> {
  await tx
    .update(dinerJoinCodes)
    .set({ endedAt: sql`now()`, endReason: reason })
    .where(and(eq(dinerJoinCodes.orgId, orgId), eq(dinerJoinCodes.id, id)));
}

/** Revokes every live participant of the session (a re-issue: they must join again). Returns how many. */
export async function revokeParticipants(tx: Tx, orgId: string, sessionId: string): Promise<number> {
  const rows = await tx
    .update(dinerParticipants)
    .set({ revokedAt: sql`now()` })
    .where(and(eq(dinerParticipants.orgId, orgId), eq(dinerParticipants.sessionId, sessionId), sql`${dinerParticipants.revokedAt} is null`))
    .returning({ id: dinerParticipants.id });
  return rows.length;
}

/**
 * The moment a non-open table closed, on the DATABASE's side: when it was voided (the tablet's clock, a time AHEAD of the database clock is not believed: the receipt's arrival is used instead, else now()), else when its sales receipt arrived. Null when neither is on record. Alias `s` = table_sessions. Shared by the purge and the feedback window so both agree.
 */
export const sessionClosedAtSql = sql`coalesce(case when s.voided_at_device <= now() then s.voided_at_device end, (select max(r.received_at) from pos_sales_receipts r where r.store_id = s.store_id and r.table_session_id = s.id), least(now(), s.voided_at_device))`;

/**
 * Privacy: on tables that closed more than `afterHours` ago, the participants' device and ip hashes go to NULL (`purged_at` stamped). The table closed when it was voided
 * (`voided_at_device`) or when its sales receipt arrived (`received_at`). A second run changes nothing. Rows are kept for counts. Returns how many.
 */
export async function purgeParticipants(tx: Tx, orgId: string, afterHours: number): Promise<number> {
  const rows = rowsOf(
    await tx.execute(sql`
      update diner_participants p set device_hash = null, ip_hash = null, purged_at = now()
       where p.org_id = ${orgId} and p.purged_at is null
         and exists (
           select 1 from table_sessions s
            where s.store_id = p.store_id and s.id = p.session_id and s.status <> 'open'
              and ${sessionClosedAtSql}
                  < now() - make_interval(hours => ${afterHours}))
      returning p.id`),
  );
  return rows.length;
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------
// DINER (shareat_diner; column grants only)
// ---------------------------------------------------------------------------------------------------------------------------------------------------------------

export interface TableOfCode extends LiveCodeRow {
  readonly sessionMode: string;
  readonly sessionStatus: string;
  readonly standId: string | null;
  readonly headsCashier: number;
  readonly headsServer: number | null;
}

const tableOf = (r: Row): TableOfCode => ({
  ...liveCodeOf(r),
  sessionMode: String(r.s_mode),
  sessionStatus: String(r.s_status),
  standId: r.stand_id === null ? null : String(r.stand_id),
  headsCashier: Number(r.heads_cashier),
  headsServer: r.heads_server === null ? null : Number(r.heads_server),
});

/** The LIVE code with this text (and its table), or undefined. Only codes not ended count; whether it is inside its life is `inLife`. */
export async function findLiveCodeByText(tx: Tx, orgId: string, code: string): Promise<TableOfCode | undefined> {
  const [r] = rowsOf(
    await tx.execute(sql`
      select c.id, c.org_id, c.store_id, c.session_id, c.code, c.version, c.expires_at, (c.expires_at > now()) as in_life,
             s.mode as s_mode, s.status as s_status, s.stand_id, s.heads_cashier, s.heads_server
        from diner_join_codes c join table_sessions s on s.store_id = c.store_id and s.id = c.session_id
       where c.org_id = ${orgId} and c.code = ${code} and c.ended_at is null limit 1`),
  );
  return r ? tableOf(r) : undefined;
}

/** The session's LIVE code and table (the QR's path: it names the session, then its version is compared). */
export async function findLiveCodeOfSession(tx: Tx, orgId: string, storeId: string, sessionId: string): Promise<TableOfCode | undefined> {
  const [r] = rowsOf(
    await tx.execute(sql`
      select c.id, c.org_id, c.store_id, c.session_id, c.code, c.version, c.expires_at, (c.expires_at > now()) as in_life,
             s.mode as s_mode, s.status as s_status, s.stand_id, s.heads_cashier, s.heads_server
        from diner_join_codes c join table_sessions s on s.store_id = c.store_id and s.id = c.session_id
       where c.org_id = ${orgId} and c.store_id = ${storeId} and c.session_id = ${sessionId} and c.ended_at is null limit 1`),
  );
  return r ? tableOf(r) : undefined;
}

/**
 * T-722f - names the store this phone's table belongs to, for the rest of the transaction (`app.diner_store`). The RESTRICTIVE policies of migration 0333 on every store-keyed menu table
 * (offers, option offers, dayparts, stations, routes, sold-out marks, day closes) read it, so a diner transaction sees ONE store's rows. Unset = no row (fail closed).
 * Call it with the store of the verified table only (`checkDinerParticipant` does).
 */
export async function bindStore(tx: Tx, storeId: string): Promise<void> {
  await tx.execute(sql`select set_config('app.diner_store', ${storeId}, true)`);
}

export interface DinerStoreRow {
  readonly name: string;
  /** `pos_stores.mode`; undefined when the store has no POS row (treated as off). */
  readonly posMode: string | undefined;
  /** T-727: `pos_stores.diner_app_enabled`, the STORE's own switch (false when the store has no POS row). */
  readonly dinerAppEnabled: boolean;
}

export async function getStoreForDiner(tx: Tx, orgId: string, storeId: string): Promise<DinerStoreRow | undefined> {
  const [r] = rowsOf(
    await tx.execute(sql`
      select s.name, p.mode as pos_mode, p.diner_app_enabled as app_on from stores s left join pos_stores p on p.store_id = s.id and p.org_id = s.org_id
       where s.org_id = ${orgId} and s.id = ${storeId} limit 1`),
  );
  return r
    ? { name: String(r.name), posMode: r.pos_mode === null || r.pos_mode === undefined ? undefined : String(r.pos_mode), dinerAppEnabled: r.app_on === true }
    : undefined;
}

export async function getStandForDiner(tx: Tx, orgId: string, storeId: string, standId: string): Promise<{ number: number; name: string | null } | undefined> {
  const [r] = rowsOf(await tx.execute(sql`select number, name from pos_stands where org_id = ${orgId} and store_id = ${storeId} and id = ${standId} limit 1`));
  return r ? { number: Number(r.number), name: r.name === null ? null : String(r.name) } : undefined;
}

/** One transaction-scoped lock per session, so two phones joining the last seat cannot both take it. Needs no grant (advisory locks are open to every role). */
export async function lockSessionJoin(tx: Tx, sessionId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'diner_join:' + sessionId}, 0))`);
}

export interface ParticipantRow {
  readonly id: string;
  readonly sessionId: string;
  readonly joinVersion: number;
  readonly revoked: boolean;
  /** The participant's hashes were purged (the visit ended long ago). */
  readonly purged: boolean;
}

const participantOf = (r: Row): ParticipantRow => ({ id: String(r.id), sessionId: String(r.session_id), joinVersion: Number(r.join_version), revoked: r.revoked_at !== null, purged: r.purged_at !== null && r.purged_at !== undefined });

/** This device's un-revoked participant at the session. */
export async function findParticipantByDevice(tx: Tx, orgId: string, sessionId: string, deviceHash: string): Promise<ParticipantRow | undefined> {
  const [r] = rowsOf(
    await tx.execute(sql`
      select id, session_id, join_version, revoked_at, purged_at from diner_participants
       where org_id = ${orgId} and session_id = ${sessionId} and device_hash = ${deviceHash} and revoked_at is null limit 1`),
  );
  return r ? participantOf(r) : undefined;
}

export async function getParticipant(tx: Tx, orgId: string, participantId: string): Promise<ParticipantRow | undefined> {
  const [r] = rowsOf(await tx.execute(sql`select id, session_id, join_version, revoked_at, purged_at from diner_participants where org_id = ${orgId} and id = ${participantId} limit 1`));
  return r ? participantOf(r) : undefined;
}

/** Un-revoked participants of the session that joined under `version`. */
export async function countLiveParticipants(tx: Tx, orgId: string, sessionId: string, version: number): Promise<number> {
  const [r] = rowsOf(
    await tx.execute(sql`
      select count(*)::int as n from diner_participants
       where org_id = ${orgId} and session_id = ${sessionId} and join_version = ${version} and revoked_at is null`),
  );
  return Number(r?.n ?? 0);
}

export async function insertParticipant(tx: Tx, a: { orgId: string; storeId: string; sessionId: string; joinVersion: number; deviceHash: string; ipHash: string }): Promise<string> {
  const [r] = rowsOf(
    await tx.execute(sql`
      insert into diner_participants (org_id, store_id, session_id, join_version, device_hash, ip_hash)
      values (${a.orgId}, ${a.storeId}, ${a.sessionId}, ${a.joinVersion}, ${a.deviceHash}, ${a.ipHash}) returning id`),
  );
  return String(r!.id);
}

/** A device that joins again keeps its slot; only the address hash is refreshed. */
export async function touchIp(tx: Tx, orgId: string, participantId: string, ipHash: string): Promise<void> {
  await tx.update(dinerParticipants).set({ ipHash }).where(and(eq(dinerParticipants.orgId, orgId), eq(dinerParticipants.id, participantId)));
}

/** The session's LIVE code and table by session id alone (a later diner call carries the session id in its signed cookie). */
export async function findLiveCodeOfSessionById(tx: Tx, orgId: string, sessionId: string): Promise<TableOfCode | undefined> {
  const [r] = rowsOf(
    await tx.execute(sql`
      select c.id, c.org_id, c.store_id, c.session_id, c.code, c.version, c.expires_at, (c.expires_at > now()) as in_life,
             s.mode as s_mode, s.status as s_status, s.stand_id, s.heads_cashier, s.heads_server
        from diner_join_codes c join table_sessions s on s.store_id = c.store_id and s.id = c.session_id
       where c.org_id = ${orgId} and c.session_id = ${sessionId} and c.ended_at is null limit 1`),
  );
  return r ? tableOf(r) : undefined;
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------
// STAFF (shareat_app), T-727: the ERP "Table codes" page
// ---------------------------------------------------------------------------------------------------------------------------------------------------------------

export interface LiveCodeListRow {
  readonly id: string;
  readonly sessionId: string;
  readonly standId: string | null;
  readonly tableNumber: number | null;
  readonly tableName: string | null;
  readonly code: string;
  readonly version: number;
  readonly issuedByName: string | null;
  readonly issuedAt: Date;
  readonly expiresAt: Date;
  /** Phones that joined under this code's version and are not signed out. */
  readonly phones: number;
}

/** The store's LIVE codes (not ended, table still open), newest first, with how many phones are joined. Reads staff columns, so it runs as `shareat_app`. */
export async function listLiveCodesForStore(tx: Tx, orgId: string, storeId: string): Promise<LiveCodeListRow[]> {
  const rows = rowsOf(
    await tx.execute(sql`
      select c.id, c.session_id, s.stand_id, st.number as stand_number, st.name as stand_name, c.code, c.version,
             p.display_name as issued_by_name, c.issued_at, c.expires_at,
             (select count(*)::int from diner_participants d
               where d.org_id = c.org_id and d.session_id = c.session_id and d.join_version = c.version and d.revoked_at is null) as phones
        from diner_join_codes c
        join table_sessions s on s.store_id = c.store_id and s.id = c.session_id
        left join pos_stands st on st.org_id = c.org_id and st.store_id = c.store_id and st.id = s.stand_id
        left join persons p on p.org_id = c.org_id and p.id = c.issued_by
       where c.org_id = ${orgId} and c.store_id = ${storeId} and c.ended_at is null and c.expires_at > now() and s.status = 'open'
       order by c.issued_at desc, c.id desc`),
  );
  return rows.map((r) => ({
    id: String(r.id),
    sessionId: String(r.session_id),
    standId: r.stand_id === null ? null : String(r.stand_id),
    tableNumber: r.stand_number === null ? null : Number(r.stand_number),
    tableName: r.stand_name === null ? null : String(r.stand_name),
    code: String(r.code),
    version: Number(r.version),
    issuedByName: r.issued_by_name === null ? null : String(r.issued_by_name),
    issuedAt: new Date(r.issued_at as string | Date),
    expiresAt: new Date(r.expires_at as string | Date),
    phones: Number(r.phones),
  }));
}

/** One LIVE code of the store by id, locked for the change (End code), or undefined. */
export async function getLiveCodeForStoreById(tx: Tx, orgId: string, storeId: string, codeId: string): Promise<LiveCodeRow | undefined> {
  const [r] = rowsOf(
    await tx.execute(sql`
      select id, org_id, store_id, session_id, code, version, expires_at, (expires_at > now()) as in_life
        from diner_join_codes where org_id = ${orgId} and store_id = ${storeId} and id = ${codeId} and ended_at is null for update`),
  );
  return r ? liveCodeOf(r) : undefined;
}
