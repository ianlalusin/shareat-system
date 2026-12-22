/**
 * The only place SQL is written for the customer lobby (T-455, migration 0215): `lobby_stores`, `lobby_entries`, `lobby_entry_lines`,
 * `lobby_entry_line_options`, `lobby_birthday_requests` (the purge; from S6a the birthday-song request too) and `lobby_discount_claims` (expiry, and from S7a the claim itself).
 * docs/tasks/455-customer-lobby.md.
 *
 * Every function takes the caller's transaction and an org id and filters by it explicitly as well as by RLS. No function here opens a
 * transaction, and none deletes: the nightly purge only NULLs personal columns, and an expired claim keeps its row.
 * Times are the DATABASE's clock (`now()`), never the process clock: the 5-minute POS window, the 1-hour network window, the 3-hour
 * entry life and the 24-hour purge all compare against `now()` in SQL.
 */
import { randomInt } from 'node:crypto';
import { and, asc, desc, eq, inArray, isNotNull, or, sql } from 'drizzle-orm';
import type { Tx } from '../client';
import { lobbyBirthdayRequests, lobbyDiscountClaims, lobbyEntries, lobbyStores } from '../../schema/lobby';
import { tableSessions } from '../../schema/pos-v2';
import { stores } from '../../schema/stores';

export const LIVE_STATUSES = ['waiting', 'called'] as const;
export const CLOSED_STATUSES = ['seated', 'cancelled', 'removed', 'expired'] as const;

/** A random 4-digit booking code, 1000-9999 (never a counter, never a leading zero). */
export function randomBookingCode(): string {
  return String(randomInt(1000, 10000));
}

export interface LobbyStoreRow {
  readonly enabled: boolean;
  readonly paused: boolean;
  readonly maxLiveEntries: number;
  /** T-741 S1: the birthday-song and discount-claim switches (the ERP lobby panel reads and writes them). */
  readonly birthdayEnabled: boolean;
  readonly claimsEnabled: boolean;
  /** T-741 S2: the three lobby limits (per store; the check-in locks this row, so reading them costs no extra query). */
  readonly checkinsPerIpHour: number;
  readonly entryTtlHours: number;
  readonly partyMax: number;
  /** POS stamped `pos_seen_at` within the window, judged on the database clock. */
  readonly posFresh: boolean;
}

/** The store's lobby switches. `forUpdate` serialises concurrent check-ins of one store so the live cap cannot be overshot. */
export async function getLobbyStore(tx: Tx, orgId: string, storeId: string, posWindowMinutes: number, forUpdate: boolean): Promise<LobbyStoreRow | undefined> {
  const q = tx
    .select({
      enabled: lobbyStores.enabled,
      paused: lobbyStores.paused,
      maxLiveEntries: lobbyStores.maxLiveEntries,
      birthdayEnabled: lobbyStores.birthdayEnabled,
      claimsEnabled: lobbyStores.claimsEnabled,
      checkinsPerIpHour: lobbyStores.checkinsPerIpHour,
      entryTtlHours: lobbyStores.entryTtlHours,
      partyMax: lobbyStores.partyMax,
      posFresh: sql<boolean>`coalesce(${lobbyStores.posSeenAt} > now() - make_interval(mins => ${posWindowMinutes}), false)`,
    })
    .from(lobbyStores)
    .where(and(eq(lobbyStores.orgId, orgId), eq(lobbyStores.storeId, storeId)))
    .limit(1);
  const [row] = forUpdate ? await q.for('update') : await q;
  return row;
}

/**
 * T-455 S9a: every organisation that has at least one `lobby_stores` row, in ascending id. The nightly job's org list (DEF-742): this reads ACROSS orgs, so the caller
 * must be on `systemTransaction` (RLS would show one org or none to any other principal). Returns ids only: no name, no store, no count.
 */
export async function listOrgIdsWithLobbyStore(tx: Tx): Promise<string[]> {
  const rows = await tx.selectDistinct({ orgId: lobbyStores.orgId }).from(lobbyStores).orderBy(asc(lobbyStores.orgId));
  return rows.map((r) => r.orgId);
}

/**
 * T-455 S3: a store's id from its public code. T-581: the code matches in any letter case (phones re-type links in lower case), within this org.
 * undefined when the code names no store of this org, or when two codes of this org differ only by case (refuse, never pick one).
 */
export async function getStoreIdByCode(tx: Tx, orgId: string, code: string): Promise<string | undefined> {
  const rows = await tx.select({ id: stores.id }).from(stores).where(and(eq(stores.orgId, orgId), sql`lower(${stores.code}) = lower(${code})`)).limit(2);
  return rows.length === 1 ? rows[0]!.id : undefined;
}

/** T-455 S4: the store's public display name (shown on the diner's lobby screen). undefined when the store is not of this org. */
export async function getStoreName(tx: Tx, orgId: string, storeId: string): Promise<string | undefined> {
  const [row] = await tx.select({ name: stores.name }).from(stores).where(and(eq(stores.orgId, orgId), eq(stores.id, storeId))).limit(1);
  return row?.name;
}

export async function storeExists(tx: Tx, orgId: string, storeId: string): Promise<boolean> {
  const [row] = await tx.select({ id: stores.id }).from(stores).where(and(eq(stores.orgId, orgId), eq(stores.id, storeId))).limit(1);
  return row !== undefined;
}

export interface EntryRow {
  readonly id: string;
  readonly orgId: string;
  readonly storeId: string;
  readonly source: 'lobby' | 'staff';
  readonly code: string;
  readonly displayName: string | null;
  readonly partySize: number;
  readonly note: string | null;
  readonly phone: string | null;
  readonly status: 'waiting' | 'called' | 'seated' | 'cancelled' | 'removed' | 'expired';
  readonly deviceHash: string | null;
  readonly standLabel: string | null;
  readonly handoffUrl: string | null;
  /** The hand-off link is still inside its life, on the database clock. */
  readonly handoffLive: boolean;
  readonly createdAt: Date;
  readonly calledAt: Date | null;
  /** Older than the store's `entry_ttl_hours` at read time, on the database clock. */
  readonly stale: boolean;
}

/** Past the store's own `entry_ttl_hours` (T-741 S2; 3 when the store has no row), on the database clock. */
const STALE_SQL = sql<boolean>`lobby_entries.created_at < now() - make_interval(hours => coalesce((select ls.entry_ttl_hours from lobby_stores ls where ls.org_id = lobby_entries.org_id and ls.store_id = lobby_entries.store_id), 3))`;

function entryCols() {
  return {
    id: lobbyEntries.id,
    orgId: lobbyEntries.orgId,
    storeId: lobbyEntries.storeId,
    source: lobbyEntries.source,
    code: lobbyEntries.code,
    displayName: lobbyEntries.displayName,
    partySize: lobbyEntries.partySize,
    note: lobbyEntries.note,
    phone: lobbyEntries.phone,
    status: lobbyEntries.status,
    deviceHash: lobbyEntries.deviceHash,
    standLabel: lobbyEntries.standLabel,
    handoffUrl: lobbyEntries.handoffUrl,
    handoffLive: sql<boolean>`coalesce(${lobbyEntries.handoffExpiresAt} > now(), false)`,
    createdAt: lobbyEntries.createdAt,
    calledAt: lobbyEntries.calledAt,
    stale: STALE_SQL,
  };
}

/** The store's LIVE entry (waiting / called) of one phone. At most one exists (partial unique index). */
export async function findLiveByDevice(tx: Tx, orgId: string, storeId: string, deviceHash: string): Promise<EntryRow | undefined> {
  const [row] = await tx
    .select(entryCols())
    .from(lobbyEntries)
    .where(
      and(
        eq(lobbyEntries.orgId, orgId),
        eq(lobbyEntries.storeId, storeId),
        eq(lobbyEntries.deviceHash, deviceHash),
        inArray(lobbyEntries.status, [...LIVE_STATUSES]),
      ),
    )
    .limit(1)
    .for('update');
  return row;
}

/** The phone's most recent entry at the store, live or closed (the screen shows what became of it). Locked: the hand-off link is read once. */
export async function findLatestByDevice(tx: Tx, orgId: string, storeId: string, deviceHash: string): Promise<EntryRow | undefined> {
  const [row] = await tx
    .select(entryCols())
    .from(lobbyEntries)
    .where(and(eq(lobbyEntries.orgId, orgId), eq(lobbyEntries.storeId, storeId), eq(lobbyEntries.deviceHash, deviceHash)))
    .orderBy(sql`${lobbyEntries.createdAt} desc`, sql`${lobbyEntries.id} desc`)
    .limit(1)
    .for('update');
  return row;
}

/** A replay of this phone's own request id. Matches on the device too: another phone never receives this entry. */
export async function findByClientRequestId(tx: Tx, orgId: string, storeId: string, deviceHash: string, clientRequestId: string): Promise<EntryRow | undefined> {
  const [row] = await tx
    .select(entryCols())
    .from(lobbyEntries)
    .where(and(eq(lobbyEntries.orgId, orgId), eq(lobbyEntries.storeId, storeId), eq(lobbyEntries.deviceHash, deviceHash), eq(lobbyEntries.clientRequestId, clientRequestId)))
    .limit(1);
  return row;
}

/** One entry of this org by id, locked for the move that follows. */
export async function getEntryForUpdate(tx: Tx, orgId: string, entryId: string): Promise<EntryRow | undefined> {
  const [row] = await tx
    .select(entryCols())
    .from(lobbyEntries)
    .where(and(eq(lobbyEntries.orgId, orgId), eq(lobbyEntries.id, entryId)))
    .limit(1)
    .for('update');
  return row;
}

/** Check-ins (any status) from one network at one store in the last `minutes`. */
export async function countFromIp(tx: Tx, orgId: string, storeId: string, ipHash: string, minutes: number): Promise<number> {
  const [r] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(lobbyEntries)
    .where(
      and(
        eq(lobbyEntries.orgId, orgId),
        eq(lobbyEntries.storeId, storeId),
        eq(lobbyEntries.ipHash, ipHash),
        sql`${lobbyEntries.createdAt} > now() - make_interval(mins => ${minutes})`,
      ),
    );
  return r?.n ?? 0;
}

export async function countLive(tx: Tx, orgId: string, storeId: string): Promise<number> {
  const [r] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(lobbyEntries)
    .where(and(eq(lobbyEntries.orgId, orgId), eq(lobbyEntries.storeId, storeId), inArray(lobbyEntries.status, [...LIVE_STATUSES])));
  return r?.n ?? 0;
}

export interface NewEntry {
  readonly orgId: string;
  readonly storeId: string;
  readonly source: 'lobby' | 'staff';
  readonly displayName: string;
  readonly partySize: number;
  readonly note: string | null;
  readonly phone: string | null;
  readonly deviceHash: string | null;
  readonly ipHash: string | null;
  readonly clientRequestId: string | null;
  readonly actedByPersonId: string | null;
}

export type InsertResult =
  | { readonly kind: 'created'; readonly id: string; readonly code: string }
  | { readonly kind: 'exists'; readonly id: string }
  | { readonly kind: 'exhausted' }
  /** The request id is already used at this store by ANOTHER phone: refused, never answered with that phone's entry. */
  | { readonly kind: 'request_taken' };

/**
 * Insert a waiting entry, trying up to `attempts` random codes IN TOTAL. `ON CONFLICT DO NOTHING` skips a unique clash without
 * aborting the transaction (no savepoint needed, the caller's transaction stays usable). When nothing is inserted the reason is
 * looked up: the phone already holds a live entry, or the client request id was already used -> `exists` with that entry; otherwise
 * the code was taken -> try the next one. After `attempts` clashes -> `exhausted`.
 */
export async function insertEntryWithCode(tx: Tx, e: NewEntry, randomCode: () => string, attempts: number): Promise<InsertResult> {
  for (let i = 0; i < attempts; i++) {
    const code = randomCode();
    const [row] = await tx
      .insert(lobbyEntries)
      .values({
        orgId: e.orgId,
        storeId: e.storeId,
        source: e.source,
        code,
        displayName: e.displayName,
        partySize: e.partySize,
        note: e.note,
        phone: e.phone,
        status: 'waiting',
        deviceHash: e.deviceHash,
        ipHash: e.ipHash,
        clientRequestId: e.clientRequestId,
        actedByPersonId: e.actedByPersonId,
      })
      .onConflictDoNothing()
      .returning({ id: lobbyEntries.id });
    if (row) return { kind: 'created', id: row.id, code };
    if (e.deviceHash !== null) {
      const [live] = await tx
        .select({ id: lobbyEntries.id })
        .from(lobbyEntries)
        .where(and(eq(lobbyEntries.orgId, e.orgId), eq(lobbyEntries.storeId, e.storeId), eq(lobbyEntries.deviceHash, e.deviceHash), inArray(lobbyEntries.status, [...LIVE_STATUSES])))
        .limit(1);
      if (live) return { kind: 'exists', id: live.id };
    }
    if (e.clientRequestId !== null) {
      const [same] = await tx
        .select({ id: lobbyEntries.id, deviceHash: lobbyEntries.deviceHash })
        .from(lobbyEntries)
        .where(and(eq(lobbyEntries.orgId, e.orgId), eq(lobbyEntries.storeId, e.storeId), eq(lobbyEntries.clientRequestId, e.clientRequestId)))
        .limit(1);
      if (same) return same.deviceHash === e.deviceHash ? { kind: 'exists', id: same.id } : { kind: 'request_taken' };
    }
  }
  return { kind: 'exhausted' };
}

/** Earlier live entries of the SAME store: waiting or called, created before this one (ties broken by the time-ordered id). */
export async function partiesAhead(tx: Tx, orgId: string, entryId: string): Promise<number> {
  const rows = (await tx.execute(sql`
    select count(*)::int as n
      from lobby_entries e
      join lobby_entries me on me.org_id = e.org_id and me.store_id = e.store_id
     where me.org_id = ${orgId} and me.id = ${entryId}
       and e.status in ('waiting', 'called')
       and (e.created_at, e.id) < (me.created_at, me.id)
  `)) as unknown as { n: number }[];
  return rows[0]?.n ?? 0;
}

/** Live entries of one store, oldest first (the staff list). */
export async function listLive(tx: Tx, orgId: string, storeId: string): Promise<EntryRow[]> {
  return tx
    .select(entryCols())
    .from(lobbyEntries)
    .where(and(eq(lobbyEntries.orgId, orgId), eq(lobbyEntries.storeId, storeId), inArray(lobbyEntries.status, [...LIVE_STATUSES])))
    .orderBy(asc(lobbyEntries.createdAt), asc(lobbyEntries.id));
}

export async function markCalled(tx: Tx, orgId: string, entryId: string, personId: string): Promise<void> {
  await tx
    .update(lobbyEntries)
    .set({ status: 'called', calledAt: sql`now()`, actedByPersonId: personId })
    .where(and(eq(lobbyEntries.orgId, orgId), eq(lobbyEntries.id, entryId)));
}

/** waiting|called -> seated. A seated entry is closed too (the 24 h purge clock runs from `closed_at`). `joinUrl` set only when given. */
export async function markSeated(
  tx: Tx,
  orgId: string,
  entryId: string,
  a: { personId: string; sessionRef: string; standLabel: string; joinUrl: string | null; handoffHours: number },
): Promise<void> {
  await tx
    .update(lobbyEntries)
    .set({
      status: 'seated',
      sessionRef: a.sessionRef,
      standLabel: a.standLabel,
      seatedAt: sql`now()`,
      closedAt: sql`now()`,
      actedByPersonId: a.personId,
      ...(a.joinUrl === null
        ? {}
        : { handoffUrl: a.joinUrl, handoffExpiresAt: sql`now() + make_interval(hours => ${a.handoffHours})` }),
    })
    .where(and(eq(lobbyEntries.orgId, orgId), eq(lobbyEntries.id, entryId)));
}

/** waiting|called -> cancelled | removed | expired, with `closed_at`. `personId` is the staffer for `removed`, null otherwise. */
export async function markClosed(tx: Tx, orgId: string, entryId: string, status: 'cancelled' | 'removed' | 'expired', personId: string | null): Promise<void> {
  await tx
    .update(lobbyEntries)
    .set({ status, closedAt: sql`now()`, ...(personId === null ? {} : { actedByPersonId: personId }) })
    .where(and(eq(lobbyEntries.orgId, orgId), eq(lobbyEntries.id, entryId)));
}

/** Clear the one-time hand-off link and its expiry together (the pair CHECK). */
export async function clearHandoff(tx: Tx, orgId: string, entryId: string): Promise<void> {
  await tx
    .update(lobbyEntries)
    .set({ handoffUrl: null, handoffExpiresAt: null })
    .where(and(eq(lobbyEntries.orgId, orgId), eq(lobbyEntries.id, entryId)));
}

/** Every PENDING claim of one entry becomes expired; name and ID number go to NULL (the personal-data CHECK). Returns how many. */
export async function expirePendingClaimsOfEntry(tx: Tx, orgId: string, entryId: string): Promise<number> {
  const rows = await tx
    .update(lobbyDiscountClaims)
    .set({ status: 'expired', holderName: null, idNumber: null, decidedAt: sql`now()` })
    .where(and(eq(lobbyDiscountClaims.orgId, orgId), eq(lobbyDiscountClaims.entryId, entryId), eq(lobbyDiscountClaims.status, 'pending')))
    .returning({ id: lobbyDiscountClaims.id });
  return rows.length;
}

/** Live entries older than their store's `entry_ttl_hours` -> expired (closed_at set). Returns their ids so the caller can expire their claims. */
export async function expireStaleEntries(tx: Tx, orgId: string): Promise<string[]> {
  const rows = await tx
    .update(lobbyEntries)
    .set({ status: 'expired', closedAt: sql`now()` })
    .where(
      and(
        eq(lobbyEntries.orgId, orgId),
        inArray(lobbyEntries.status, [...LIVE_STATUSES]),
        STALE_SQL,
      ),
    )
    .returning({ id: lobbyEntries.id });
  return rows.map((r) => r.id);
}

/**
 * Pending claims are swept (expired, name and ID NULL) when: their entry closed UNSEATED (immediately); their entry was SEATED and closed more than
 * `seatedGraceMinutes` ago (S6a ruling 13: a claim awaiting approval at a table that sat a moment ago must live); or the claim itself is older than
 * `maxAgeHours`. A pending claim on a seated entry that closed recently is NOT swept (S7a ruling, case D4).
 */
export async function sweepStalePendingClaims(tx: Tx, orgId: string, maxAgeHours: number, seatedGraceMinutes = 180): Promise<number> {
  const rows = await tx
    .update(lobbyDiscountClaims)
    .set({ status: 'expired', holderName: null, idNumber: null, decidedAt: sql`now()` })
    .where(
      and(
        eq(lobbyDiscountClaims.orgId, orgId),
        eq(lobbyDiscountClaims.status, 'pending'),
        or(
          sql`${lobbyDiscountClaims.createdAt} < now() - make_interval(hours => ${maxAgeHours})`,
          sql`exists (select 1 from lobby_entries e where e.org_id = ${lobbyDiscountClaims.orgId} and e.id = ${lobbyDiscountClaims.entryId} and (
                e.status in ('cancelled','removed','expired')
                or (e.status = 'seated' and e.closed_at < now() - make_interval(mins => ${seatedGraceMinutes}))))`,
        ),
      ),
    )
    .returning({ id: lobbyDiscountClaims.id });
  return rows.length;
}

const closedMoreThan = (afterHours: number) =>
  sql`${lobbyEntries.closedAt} < now() - make_interval(hours => ${afterHours})`;

/**
 * The retention purge (section 4.7): on entries closed more than `afterHours` ago, the personal columns go to NULL. Rows are never
 * deleted and counts, times, codes and outcomes stay. Rows already purged are not touched again (idempotent). Returns the entries changed.
 */
export async function purgeClosedEntries(tx: Tx, orgId: string, afterHours: number): Promise<number> {
  const rows = await tx
    .update(lobbyEntries)
    .set({ displayName: null, phone: null, note: null, deviceHash: null, ipHash: null, handoffUrl: null, handoffExpiresAt: null })
    .where(
      and(
        eq(lobbyEntries.orgId, orgId),
        inArray(lobbyEntries.status, [...CLOSED_STATUSES]),
        isNotNull(lobbyEntries.closedAt),
        closedMoreThan(afterHours),
        or(
          isNotNull(lobbyEntries.displayName),
          isNotNull(lobbyEntries.phone),
          isNotNull(lobbyEntries.note),
          isNotNull(lobbyEntries.deviceHash),
          isNotNull(lobbyEntries.ipHash),
          isNotNull(lobbyEntries.handoffUrl),
          isNotNull(lobbyEntries.handoffExpiresAt),
        ),
      ),
    )
    .returning({ id: lobbyEntries.id });
  return rows.length;
}

/** The celebrant's name on the birthday requests of entries closed more than `afterHours` ago. */
export async function purgeBirthdayNames(tx: Tx, orgId: string, afterHours: number): Promise<number> {
  const rows = await tx
    .update(lobbyBirthdayRequests)
    .set({ celebrantName: null })
    .where(
      and(
        eq(lobbyBirthdayRequests.orgId, orgId),
        isNotNull(lobbyBirthdayRequests.celebrantName),
        sql`exists (select 1 from lobby_entries e where e.org_id = ${lobbyBirthdayRequests.orgId} and e.id = ${lobbyBirthdayRequests.entryId}
              and e.status in ('seated','cancelled','removed','expired') and e.closed_at < now() - make_interval(hours => ${afterHours}))`,
      ),
    )
    .returning({ id: lobbyBirthdayRequests.id });
  return rows.length;
}

// ------------------------------------------------------------------------------------------------ T-455 S5: the POS tablet's reads

export interface TerminalLineRow {
  readonly entryId: string;
  readonly lineKind: 'package' | 'a_la_carte';
  readonly qty: number;
  readonly variantId: string;
  readonly optionValueIds: string[];
  /** Item name, plus the variant's label when it has one. */
  readonly label: string;
  /** The store's ACTIVE menu_pos_v1_links key for this variant, or null (the screen then shows the label as text). */
  readonly posItemKey: string | null;
}

/** Stamp the POS card's poll time on the store's lobby row. Returns false when the store has no `lobby_stores` row (none is created). */
export async function stampPosSeen(tx: Tx, orgId: string, storeId: string): Promise<boolean> {
  const rows = await tx
    .update(lobbyStores)
    .set({ posSeenAt: sql`now()` })
    .where(and(eq(lobbyStores.orgId, orgId), eq(lobbyStores.storeId, storeId)))
    .returning({ storeId: lobbyStores.storeId });
  return rows.length > 0;
}

/**
 * Throttled heartbeat stamp for `/api/pos/state`: updates `pos_seen_at` only when null or older than `staleSeconds` (default 30s)
 * so a 3s poll does not write 20 rows/min while staying well inside the 5-minute diner check-in window.
 */
export async function stampPosSeenIfStale(tx: Tx, orgId: string, storeId: string, staleSeconds = 30): Promise<boolean> {
  const rows = await tx
    .update(lobbyStores)
    .set({ posSeenAt: sql`now()` })
    .where(
      and(
        eq(lobbyStores.orgId, orgId),
        eq(lobbyStores.storeId, storeId),
        or(sql`${lobbyStores.posSeenAt} is null`, sql`${lobbyStores.posSeenAt} < now() - make_interval(secs => ${staleSeconds})`),
      ),
    )
    .returning({ storeId: lobbyStores.storeId });
  return rows.length > 0;
}

/** Lightweight change fingerprints for live lobby entries and open birthday requests (piggybacked on `/api/pos/state`). */
export async function lobbyPollSignals(tx: Tx, orgId: string, storeId: string): Promise<{ lobby: string; birthday: string }> {
  const [st] = await tx
    .select({ enabled: lobbyStores.enabled, paused: lobbyStores.paused })
    .from(lobbyStores)
    .where(and(eq(lobbyStores.orgId, orgId), eq(lobbyStores.storeId, storeId)))
    .limit(1);
  if (!st) return { lobby: '0', birthday: '0' };
  const [entry] = (await tx.execute(sql`
    select count(*)::int as n,
           count(*) filter (where status = 'called')::int as called,
           coalesce(max(created_at)::text, '') as max_c,
           coalesce(max(called_at)::text, '') as max_k
      from lobby_entries
     where org_id = ${orgId} and store_id = ${storeId} and status in ('waiting', 'called')`)) as unknown as {
    n: number;
    called: number;
    max_c: string;
    max_k: string;
  }[];
  // Driven from the entry index (org, store, status, created_at), not the whole request table. A request is open only on a waiting, called or seated entry
  // (cancel, remove and purge all expire it, so the list and this agree); lobby rows are purged within a day, so 36 h bounds every live one.
  const [bday] = (await tx.execute(sql`
    select count(*)::int as n,
           count(*) filter (where b.status = 'accepted')::int as acc,
           coalesce(max(b.created_at)::text, '') as max_c,
           coalesce(max(b.scheduled_at)::text, '') as max_s
      from lobby_birthday_requests b
      join lobby_entries e on e.org_id = b.org_id and e.id = b.entry_id
     where e.org_id = ${orgId} and e.store_id = ${storeId} and e.status in ('waiting', 'called', 'seated')
       and e.created_at > now() - interval '36 hours' and b.status in ('requested', 'accepted')`)) as unknown as {
    n: number;
    acc: number;
    max_c: string;
    max_s: string;
  }[];
  return {
    lobby: `${st.enabled ? 1 : 0}${st.paused ? 1 : 0}:${entry?.n ?? 0}:${entry?.called ?? 0}:${entry?.max_c ?? ''}:${entry?.max_k ?? ''}`,
    birthday: `${bday?.n ?? 0}:${bday?.acc ?? 0}:${bday?.max_c ?? ''}:${bday?.max_s ?? ''}`,
  };
}

/** Set the store's pause switch. Returns false when the store has no `lobby_stores` row (none is created). */
export async function setPaused(tx: Tx, orgId: string, storeId: string, paused: boolean): Promise<boolean> {
  const rows = await tx
    .update(lobbyStores)
    .set({ paused, updatedAt: sql`now()` })
    .where(and(eq(lobbyStores.orgId, orgId), eq(lobbyStores.storeId, storeId)))
    .returning({ storeId: lobbyStores.storeId });
  return rows.length > 0;
}

/** T-741 S1: make sure the store has a `lobby_stores` row (column defaults: off, not paused, 60, songs on, claims on). A row already there is left untouched. */
export async function ensureLobbyStoreRow(tx: Tx, orgId: string, storeId: string): Promise<void> {
  await tx.insert(lobbyStores).values({ orgId, storeId }).onConflictDoNothing();
}

/** Only the keys present are written (drizzle skips undefined): a key the user did not touch keeps whatever the locked row has. */
export interface LobbySettingsPatch {
  readonly enabled?: boolean;
  readonly paused?: boolean;
  readonly maxLiveEntries?: number;
  readonly birthdayEnabled?: boolean;
  readonly claimsEnabled?: boolean;
  readonly checkinsPerIpHour?: number;
  readonly entryTtlHours?: number;
  readonly partyMax?: number;
}

/** T-741 S1: write the given lobby settings (sets `updated_at`). Returns false when the store has no row. */
export async function updateLobbySettings(tx: Tx, orgId: string, storeId: string, v: LobbySettingsPatch): Promise<boolean> {
  const rows = await tx
    .update(lobbyStores)
    .set({ ...v, updatedAt: sql`now()` })
    .where(and(eq(lobbyStores.orgId, orgId), eq(lobbyStores.storeId, storeId)))
    .returning({ storeId: lobbyStores.storeId });
  return rows.length > 0;
}

/** Every line of the given entries (of one store), with its option ids, a label and the store's ACTIVE POS key. Never drops a line. */
export async function listLinesForEntries(tx: Tx, orgId: string, storeId: string, entryIds: readonly string[]): Promise<TerminalLineRow[]> {
  if (entryIds.length === 0) return [];
  const idList = sql.join(entryIds.map((id) => sql`${id}::uuid`), sql`, `);
  const rows = (await tx.execute(sql`
    select l.entry_id as "entryId", l.line_kind as "lineKind", l.qty as "qty", l.variant_id as "variantId",
           coalesce((select array_agg(o.option_value_id::text order by o.option_value_id)
                       from lobby_entry_line_options o where o.org_id = l.org_id and o.line_id = l.id), '{}') as "optionValueIds",
           case when v.label is null or length(trim(v.label)) = 0 then mi.name else mi.name || ' ' || v.label end as "label",
           (select k.pos_item_key from menu_pos_v1_links k
             where k.org_id = l.org_id and k.store_id = ${storeId} and k.variant_id = l.variant_id and k.status = 'active' limit 1) as "posItemKey"
      from lobby_entry_lines l
      join menu_item_variants v on v.org_id = l.org_id and v.id = l.variant_id
      join menu_items mi on mi.org_id = v.org_id and mi.id = v.menu_item_id
     where l.org_id = ${orgId} and l.entry_id in (${idList})
     order by l.created_at, l.id
  `)) as unknown as TerminalLineRow[];
  return rows;
}


// ------------------------------------------------------------------------------------------------ T-455 S6a: the birthday-song request

export interface BirthdayRow {
  readonly id: string;
  readonly entryId: string;
  readonly storeId: string;
  /** The entry's booking code (a number, not diner data). */
  readonly code: string;
  readonly celebrantName: string | null;
  readonly status: 'requested' | 'accepted' | 'declined' | 'played' | 'expired' | 'cancelled';
  readonly scheduledAt: Date | null;
  readonly declineReason: string | null;
}

const birthdayCols = {
  id: lobbyBirthdayRequests.id,
  entryId: lobbyBirthdayRequests.entryId,
  storeId: lobbyEntries.storeId,
  code: lobbyEntries.code,
  celebrantName: lobbyBirthdayRequests.celebrantName,
  status: lobbyBirthdayRequests.status,
  scheduledAt: lobbyBirthdayRequests.scheduledAt,
  declineReason: lobbyBirthdayRequests.declineReason,
};

const joinEntry = and(eq(lobbyEntries.orgId, lobbyBirthdayRequests.orgId), eq(lobbyEntries.id, lobbyBirthdayRequests.entryId));

/** Does this store's lobby row allow birthday requests? A store with no lobby row answers false. */
export async function isBirthdayEnabled(tx: Tx, orgId: string, storeId: string): Promise<boolean> {
  const [row] = await tx
    .select({ on: lobbyStores.birthdayEnabled })
    .from(lobbyStores)
    .where(and(eq(lobbyStores.orgId, orgId), eq(lobbyStores.storeId, storeId)))
    .limit(1);
  return row?.on ?? false;
}

/** The entry's request: the live (not cancelled) one when there is one, else the newest cancelled one. */
export async function findBirthdayOfEntry(tx: Tx, orgId: string, entryId: string): Promise<BirthdayRow | undefined> {
  const [row] = await tx
    .select(birthdayCols)
    .from(lobbyBirthdayRequests)
    .innerJoin(lobbyEntries, joinEntry)
    .where(and(eq(lobbyBirthdayRequests.orgId, orgId), eq(lobbyBirthdayRequests.entryId, entryId)))
    .orderBy(sql`(${lobbyBirthdayRequests.status} = 'cancelled')`, desc(lobbyBirthdayRequests.createdAt), desc(lobbyBirthdayRequests.id))
    .limit(1);
  return row;
}

/** One request of this org by id, with its entry's store and code, the request row locked for the move that follows. */
export async function getBirthdayForUpdate(tx: Tx, orgId: string, requestId: string): Promise<BirthdayRow | undefined> {
  const [row] = await tx
    .select(birthdayCols)
    .from(lobbyBirthdayRequests)
    .innerJoin(lobbyEntries, joinEntry)
    .where(and(eq(lobbyBirthdayRequests.orgId, orgId), eq(lobbyBirthdayRequests.id, requestId)))
    .limit(1)
    .for('update', { of: lobbyBirthdayRequests });
  return row;
}

/** Insert a requested row. undefined when the entry already holds a live request (the partial unique index), without aborting the transaction. */
export async function insertBirthday(tx: Tx, orgId: string, entryId: string, celebrantName: string | null): Promise<string | undefined> {
  const [row] = await tx
    .insert(lobbyBirthdayRequests)
    .values({ orgId, entryId, celebrantName, status: 'requested' })
    .onConflictDoNothing()
    .returning({ id: lobbyBirthdayRequests.id });
  return row?.id;
}

export async function cancelBirthday(tx: Tx, orgId: string, requestId: string): Promise<void> {
  await tx
    .update(lobbyBirthdayRequests)
    .set({ status: 'cancelled' })
    .where(and(eq(lobbyBirthdayRequests.orgId, orgId), eq(lobbyBirthdayRequests.id, requestId)));
}

/** requested -> accepted with the time (the trigger stamps accepted_at). */
export async function acceptBirthdayRow(tx: Tx, orgId: string, requestId: string, scheduledAt: Date, personId: string): Promise<void> {
  await tx
    .update(lobbyBirthdayRequests)
    .set({ status: 'accepted', scheduledAt, actedByPersonId: personId })
    .where(and(eq(lobbyBirthdayRequests.orgId, orgId), eq(lobbyBirthdayRequests.id, requestId)));
}

export async function declineBirthdayRow(tx: Tx, orgId: string, requestId: string, reason: string, personId: string): Promise<void> {
  await tx
    .update(lobbyBirthdayRequests)
    .set({ status: 'declined', declineReason: reason, actedByPersonId: personId })
    .where(and(eq(lobbyBirthdayRequests.orgId, orgId), eq(lobbyBirthdayRequests.id, requestId)));
}

export async function playBirthdayRow(tx: Tx, orgId: string, requestId: string, personId: string): Promise<void> {
  await tx
    .update(lobbyBirthdayRequests)
    .set({ status: 'played', playedAt: sql`now()`, actedByPersonId: personId })
    .where(and(eq(lobbyBirthdayRequests.orgId, orgId), eq(lobbyBirthdayRequests.id, requestId)));
}

/** Accepted requests whose time passed more than `minutes` ago (database clock) -> expired. Returns the count. */
export async function expireStaleBirthdays(tx: Tx, orgId: string, minutes: number): Promise<number> {
  const rows = await tx
    .update(lobbyBirthdayRequests)
    .set({ status: 'expired' })
    .where(
      and(
        eq(lobbyBirthdayRequests.orgId, orgId),
        eq(lobbyBirthdayRequests.status, 'accepted'),
        sql`${lobbyBirthdayRequests.scheduledAt} < now() - make_interval(mins => ${minutes})`,
      ),
    )
    .returning({ id: lobbyBirthdayRequests.id });
  return rows.length;
}

/** Requested or accepted requests of SEATED entries that closed more than `minutes` ago (database clock) -> expired. Returns the count. */
export async function expireSeatedEntryBirthdays(tx: Tx, orgId: string, minutes: number): Promise<number> {
  const rows = await tx
    .update(lobbyBirthdayRequests)
    .set({ status: 'expired' })
    .where(
      and(
        eq(lobbyBirthdayRequests.orgId, orgId),
        inArray(lobbyBirthdayRequests.status, ['requested', 'accepted']),
        sql`exists (select 1 from ${lobbyEntries} e where e.id = ${lobbyBirthdayRequests.entryId} and e.org_id = ${orgId} and e.status = 'seated' and e.closed_at < now() - make_interval(mins => ${minutes}))`,
      ),
    )
    .returning({ id: lobbyBirthdayRequests.id });
  return rows.length;
}

/** An entry closed unseated: its requested AND accepted request is expired (a seated entry leaves it as it is). */
export async function expireBirthdayOfEntry(tx: Tx, orgId: string, entryId: string): Promise<number> {
  const rows = await tx
    .update(lobbyBirthdayRequests)
    .set({ status: 'expired' })
    .where(
      and(
        eq(lobbyBirthdayRequests.orgId, orgId),
        eq(lobbyBirthdayRequests.entryId, entryId),
        inArray(lobbyBirthdayRequests.status, ['requested', 'accepted']),
      ),
    )
    .returning({ id: lobbyBirthdayRequests.id });
  return rows.length;
}

export interface BirthdayListRow {
  readonly requestId: string;
  readonly entryId: string;
  readonly code: string;
  readonly displayName: string | null;
  readonly standLabel: string | null;
  readonly celebrantName: string | null;
  readonly status: 'requested' | 'accepted';
  readonly scheduledAt: Date | null;
  readonly createdAt: Date;
}

/** The store's open requests (requested + accepted), oldest first. Never selects a hash, hand-off link or phone. */
export async function listOpenBirthdays(tx: Tx, orgId: string, storeId: string): Promise<BirthdayListRow[]> {
  const rows = await tx
    .select({
      requestId: lobbyBirthdayRequests.id,
      entryId: lobbyBirthdayRequests.entryId,
      code: lobbyEntries.code,
      displayName: lobbyEntries.displayName,
      standLabel: lobbyEntries.standLabel,
      celebrantName: lobbyBirthdayRequests.celebrantName,
      status: lobbyBirthdayRequests.status,
      scheduledAt: lobbyBirthdayRequests.scheduledAt,
      createdAt: lobbyBirthdayRequests.createdAt,
    })
    .from(lobbyBirthdayRequests)
    .innerJoin(lobbyEntries, joinEntry)
    .where(and(eq(lobbyBirthdayRequests.orgId, orgId), eq(lobbyEntries.storeId, storeId), inArray(lobbyBirthdayRequests.status, ['requested', 'accepted'])))
    .orderBy(asc(lobbyBirthdayRequests.createdAt), asc(lobbyBirthdayRequests.id));
  return rows.map((r) => ({ ...r, status: r.status as 'requested' | 'accepted' }));
}


// ------------------------------------------------------------------------------------------------ T-455 S7a: the senior / PWD discount claim

/** A claim's state with its entry's facts. NEVER carries the holder name or ID number: those come only from `getClaimPii`. */
export interface ClaimRow {
  readonly id: string;
  readonly entryId: string;
  readonly storeId: string;
  readonly code: string;
  readonly kind: 'senior' | 'pwd';
  readonly idLast4: string;
  readonly ocrAssisted: boolean;
  readonly status: 'pending' | 'approved' | 'rejected' | 'expired';
  readonly rejectReason: string | null;
  readonly entryStatus: 'waiting' | 'called' | 'seated' | 'cancelled' | 'removed' | 'expired';
  readonly entrySessionRef: string | null;
  readonly standLabel: string | null;
  readonly partySize: number;
}

const claimCols = {
  id: lobbyDiscountClaims.id,
  entryId: lobbyDiscountClaims.entryId,
  storeId: lobbyEntries.storeId,
  code: lobbyEntries.code,
  kind: lobbyDiscountClaims.kind,
  idLast4: lobbyDiscountClaims.idLast4,
  ocrAssisted: lobbyDiscountClaims.ocrAssisted,
  status: lobbyDiscountClaims.status,
  rejectReason: lobbyDiscountClaims.rejectReason,
  entryStatus: lobbyEntries.status,
  entrySessionRef: lobbyEntries.sessionRef,
  standLabel: lobbyEntries.standLabel,
  partySize: lobbyEntries.partySize,
};

const claimJoinEntry = and(eq(lobbyEntries.orgId, lobbyDiscountClaims.orgId), eq(lobbyEntries.id, lobbyDiscountClaims.entryId));

/** Does this store's lobby row allow discount claims? A store with no lobby row answers false. */
export async function isClaimsEnabled(tx: Tx, orgId: string, storeId: string): Promise<boolean> {
  const [row] = await tx
    .select({ on: lobbyStores.claimsEnabled })
    .from(lobbyStores)
    .where(and(eq(lobbyStores.orgId, orgId), eq(lobbyStores.storeId, storeId)))
    .limit(1);
  return row?.on ?? false;
}

/** The entry's claims, oldest first (any status). No name, no ID number. */
export async function listClaimsOfEntry(tx: Tx, orgId: string, entryId: string): Promise<ClaimRow[]> {
  return tx
    .select(claimCols)
    .from(lobbyDiscountClaims)
    .innerJoin(lobbyEntries, claimJoinEntry)
    .where(and(eq(lobbyDiscountClaims.orgId, orgId), eq(lobbyDiscountClaims.entryId, entryId)))
    .orderBy(asc(lobbyDiscountClaims.createdAt), asc(lobbyDiscountClaims.id));
}

/** Pending + approved claims of the entry: the slots taken (rejected and expired ones free theirs). */
export async function countClaimSlots(tx: Tx, orgId: string, entryId: string): Promise<number> {
  const [r] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(lobbyDiscountClaims)
    .where(and(eq(lobbyDiscountClaims.orgId, orgId), eq(lobbyDiscountClaims.entryId, entryId), inArray(lobbyDiscountClaims.status, ['pending', 'approved'])));
  return r?.n ?? 0;
}

/** Every claim row of the entry, any status (the lifetime cap). */
export async function countClaimRows(tx: Tx, orgId: string, entryId: string): Promise<number> {
  const [r] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(lobbyDiscountClaims)
    .where(and(eq(lobbyDiscountClaims.orgId, orgId), eq(lobbyDiscountClaims.entryId, entryId)));
  return r?.n ?? 0;
}

/** The raw ID numbers of this entry's PENDING claims (at most a handful). The domain normalises and compares them, so there is one rule. */
export async function listPendingClaimIdNumbers(tx: Tx, orgId: string, entryId: string): Promise<string[]> {
  const rows = await tx
    .select({ idNumber: lobbyDiscountClaims.idNumber })
    .from(lobbyDiscountClaims)
    .where(and(eq(lobbyDiscountClaims.orgId, orgId), eq(lobbyDiscountClaims.entryId, entryId), eq(lobbyDiscountClaims.status, 'pending')));
  return rows.flatMap((r) => (r.idNumber === null ? [] : [r.idNumber]));
}

export interface NewClaim {
  readonly kind: 'senior' | 'pwd';
  readonly holderName: string;
  readonly idNumber: string;
  readonly idLast4: string;
  readonly ocrAssisted: boolean;
}

export async function insertClaim(tx: Tx, orgId: string, entryId: string, c: NewClaim): Promise<string> {
  const [row] = await tx
    .insert(lobbyDiscountClaims)
    .values({ orgId, entryId, kind: c.kind, holderName: c.holderName, idNumber: c.idNumber, idLast4: c.idLast4, ocrAssisted: c.ocrAssisted, status: 'pending' })
    .returning({ id: lobbyDiscountClaims.id });
  return (row as { id: string }).id;
}

/** One claim of this org by id with its entry's facts, the claim row locked for the move that follows. No name, no ID number. */
export async function getClaimForUpdate(tx: Tx, orgId: string, claimId: string): Promise<ClaimRow | undefined> {
  const [row] = await tx
    .select(claimCols)
    .from(lobbyDiscountClaims)
    .innerJoin(lobbyEntries, claimJoinEntry)
    .where(and(eq(lobbyDiscountClaims.orgId, orgId), eq(lobbyDiscountClaims.id, claimId)))
    .limit(1)
    .for('update', { of: lobbyDiscountClaims });
  return row;
}

/** The ONLY read of a claim's holder name and ID number (the cashier's "Open claim"). Pending claims hold them; every other state has NULLs. */
export async function getClaimPii(tx: Tx, orgId: string, claimId: string): Promise<{ holderName: string | null; idNumber: string | null } | undefined> {
  const [row] = await tx
    .select({ holderName: lobbyDiscountClaims.holderName, idNumber: lobbyDiscountClaims.idNumber })
    .from(lobbyDiscountClaims)
    .where(and(eq(lobbyDiscountClaims.orgId, orgId), eq(lobbyDiscountClaims.id, claimId)))
    .limit(1);
  return row;
}

/** W-08: the heads on the POS session a party was seated on: the billed count, the larger of the cashier's and the server's. NULL when the session is not found or has no heads (take-out is 0), so the caller falls back to the lobby party size. */
export async function getSeatedHeads(tx: Tx, orgId: string, storeId: string, sessionRef: string): Promise<number | null> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sessionRef)) return null;
  const [row] = await tx
    .select({ heads: sql<number>`greatest(${tableSessions.headsCashier}, coalesce(${tableSessions.headsServer}, 0))::int` })
    .from(tableSessions)
    .where(and(eq(tableSessions.orgId, orgId), eq(tableSessions.storeId, storeId), eq(tableSessions.id, sessionRef.toLowerCase())))
    .limit(1);
  return row && row.heads >= 1 ? row.heads : null;
}

/** True when another APPROVED claim of the same entry already carries this statutory diner reference. */
export async function dinerRefTakenInEntry(tx: Tx, orgId: string, entryId: string, statutoryDinerRef: string, exceptClaimId: string): Promise<boolean> {
  const [r] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(lobbyDiscountClaims)
    .where(
      and(
        eq(lobbyDiscountClaims.orgId, orgId),
        eq(lobbyDiscountClaims.entryId, entryId),
        eq(lobbyDiscountClaims.status, 'approved'),
        eq(lobbyDiscountClaims.statutoryDinerRef, statutoryDinerRef),
        sql`${lobbyDiscountClaims.id} <> ${exceptClaimId}`,
      ),
    );
  return (r?.n ?? 0) > 0;
}

/** pending -> approved. Name and ID go to NULL (the database CHECK); the cashier, the session, the statutory record and the time are stored. */
export async function approveClaimRow(tx: Tx, orgId: string, claimId: string, a: { sessionRef: string; statutoryDinerRef: string; personId: string }): Promise<void> {
  await tx
    .update(lobbyDiscountClaims)
    .set({
      status: 'approved',
      holderName: null,
      idNumber: null,
      sessionRef: a.sessionRef,
      statutoryDinerRef: a.statutoryDinerRef,
      actedByPersonId: a.personId,
      cardSeenAt: sql`now()`,
      decidedAt: sql`now()`,
    })
    .where(and(eq(lobbyDiscountClaims.orgId, orgId), eq(lobbyDiscountClaims.id, claimId)));
}

/** pending -> rejected with the reason. Name and ID go to NULL; the slot is free again. */
export async function rejectClaimRow(tx: Tx, orgId: string, claimId: string, reason: string, personId: string): Promise<void> {
  await tx
    .update(lobbyDiscountClaims)
    .set({ status: 'rejected', holderName: null, idNumber: null, rejectReason: reason, actedByPersonId: personId, decidedAt: sql`now()` })
    .where(and(eq(lobbyDiscountClaims.orgId, orgId), eq(lobbyDiscountClaims.id, claimId)));
}

/** The diner withdraws a pending claim: it becomes expired (the table has no 'cancelled' status), name and ID NULL, slot free. */
export async function expireClaimRow(tx: Tx, orgId: string, claimId: string): Promise<void> {
  await tx
    .update(lobbyDiscountClaims)
    .set({ status: 'expired', holderName: null, idNumber: null, decidedAt: sql`now()` })
    .where(and(eq(lobbyDiscountClaims.orgId, orgId), eq(lobbyDiscountClaims.id, claimId)));
}

export interface ApprovedClaimRow {
  readonly kind: 'senior' | 'pwd';
  readonly idLast4: string;
  readonly statutoryDinerRef: string;
}

/** T-644 S4: the APPROVED claims of one POS session at one store, oldest first. No name, no ID number (the database holds neither once a claim is approved). */
export async function listApprovedClaimsOfSession(tx: Tx, orgId: string, storeId: string, sessionRef: string): Promise<ApprovedClaimRow[]> {
  const rows = await tx
    .select({ kind: lobbyDiscountClaims.kind, idLast4: lobbyDiscountClaims.idLast4, statutoryDinerRef: lobbyDiscountClaims.statutoryDinerRef })
    .from(lobbyDiscountClaims)
    .innerJoin(lobbyEntries, claimJoinEntry)
    .where(
      and(
        eq(lobbyDiscountClaims.orgId, orgId),
        eq(lobbyEntries.storeId, storeId),
        eq(lobbyDiscountClaims.status, 'approved'),
        eq(lobbyDiscountClaims.sessionRef, sessionRef),
      ),
    )
    .orderBy(asc(lobbyDiscountClaims.createdAt), asc(lobbyDiscountClaims.id));
  // The shape CHECK makes the reference non-null on an approved row; the filter is for the type.
  return rows.flatMap((r) => (r.statutoryDinerRef === null ? [] : [{ kind: r.kind, idLast4: r.idLast4, statutoryDinerRef: r.statutoryDinerRef }]));
}

export interface ClaimListRow {
  readonly claimId: string;
  readonly entryId: string;
  readonly code: string;
  readonly displayName: string | null;
  readonly standLabel: string | null;
  readonly partySize: number;
  readonly kind: 'senior' | 'pwd';
  readonly idLast4: string;
  readonly ocrAssisted: boolean;
  readonly createdAt: Date;
}

/** The store's pending claims on live or seated entries, oldest first. Never selects a name, ID number, hash, hand-off link or phone. */
export async function listPendingClaims(tx: Tx, orgId: string, storeId: string): Promise<ClaimListRow[]> {
  return tx
    .select({
      claimId: lobbyDiscountClaims.id,
      entryId: lobbyDiscountClaims.entryId,
      code: lobbyEntries.code,
      displayName: lobbyEntries.displayName,
      standLabel: lobbyEntries.standLabel,
      partySize: lobbyEntries.partySize,
      kind: lobbyDiscountClaims.kind,
      idLast4: lobbyDiscountClaims.idLast4,
      ocrAssisted: lobbyDiscountClaims.ocrAssisted,
      createdAt: lobbyDiscountClaims.createdAt,
    })
    .from(lobbyDiscountClaims)
    .innerJoin(lobbyEntries, claimJoinEntry)
    .where(
      and(
        eq(lobbyDiscountClaims.orgId, orgId),
        eq(lobbyEntries.storeId, storeId),
        eq(lobbyDiscountClaims.status, 'pending'),
        inArray(lobbyEntries.status, ['waiting', 'called', 'seated']),
      ),
    )
    .orderBy(asc(lobbyDiscountClaims.createdAt), asc(lobbyDiscountClaims.id));
}
