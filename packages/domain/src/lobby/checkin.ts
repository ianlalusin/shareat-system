/**
 * T-455 S2 - the diner side of the customer lobby: check in, read my place, cancel (docs/tasks/455-customer-lobby.md sections 2.3, 2.4, 4.1).
 *
 * Every function takes the caller's `tx: Tx` (DEF-421) and opens no transaction. The domain never sees a raw cookie or IP: it receives
 * `deviceHash` and `ipHash`, already HMAC'd by the customer server (S2 ruling 1). SQL lives only in `lobbyRepo`.
 */
import { lobbyRepo, type Tx } from '@shareat/db';
import { LOBBY_CODE_ATTEMPTS, LOBBY_PARTY_CEILING, LOBBY_POS_STALE_MINUTES } from '@shareat/core/lobby-limits';
import { cleanParty, LOBBY_CLOSED_RAW, lobbyClosedCode, lobbyRefusal } from './refusal';

// The limits live in @shareat/core/lobby-limits (one source); re-exported so every existing import from './checkin' and the domain index keeps working.
export { LOBBY_CODE_ATTEMPTS, LOBBY_POS_STALE_MINUTES };

const MAX_REQUEST_ID = 64;

export type LobbyEntryStatus = 'waiting' | 'called' | 'seated' | 'cancelled' | 'removed' | 'expired';

export interface CheckInInput {
  readonly orgId: string;
  readonly storeId: string;
  readonly deviceHash: string;
  readonly ipHash: string;
  readonly displayName: string;
  readonly partySize: number;
  readonly note?: string | null;
  readonly clientRequestId?: string | null;
  /** Order-ahead is gone (W-06). Only here so an old client's non-empty `lines` is refused, never silently dropped. */
  readonly lines?: unknown;
}

export interface CheckInResult {
  readonly entryId: string;
  readonly code: string;
  readonly status: LobbyEntryStatus;
  readonly partiesAhead: number;
  /** false when the phone already held a live entry (or replayed its request id) and that entry was returned. */
  readonly created: boolean;
}

export interface MyEntryKey {
  readonly orgId: string;
  readonly storeId: string;
  readonly deviceHash: string;
}

export interface MyEntryView {
  readonly entryId: string;
  readonly code: string;
  readonly status: LobbyEntryStatus;
  readonly partiesAhead: number;
  readonly displayName: string | null;
  readonly partySize: number;
  readonly standLabel: string | null;
  /** The bearer link into the table session: returned ONCE to the owning cookie, then cleared. */
  readonly handoffUrl: string | null;
}

async function viewOf(tx: Tx, orgId: string, row: lobbyRepo.EntryRow, status: LobbyEntryStatus, handoffUrl: string | null): Promise<MyEntryView> {
  const live = status === 'waiting' || status === 'called';
  return {
    entryId: row.id,
    code: row.code,
    status,
    partiesAhead: live ? await lobbyRepo.partiesAhead(tx, orgId, row.id) : 0,
    displayName: row.displayName,
    partySize: row.partySize,
    standLabel: row.standLabel,
    handoffUrl,
  };
}

/** Closing an entry always expires its pending discount claims in the same run (S1 audit note 1). */
async function closeAndExpireClaims(tx: Tx, orgId: string, entryId: string, status: 'cancelled' | 'expired'): Promise<void> {
  await lobbyRepo.markClosed(tx, orgId, entryId, status, null);
  await lobbyRepo.expirePendingClaimsOfEntry(tx, orgId, entryId);
  // T-455 S6a: an entry closed unseated leaves no live birthday request behind.
  await lobbyRepo.expireBirthdayOfEntry(tx, orgId, entryId);
}

/**
 * A party checks itself in. Order (S2 ruling 6): validate -> the phone's own live entry (a returning cookie is answered BEFORE any limit;
 * one past the store's wait limit is expired and a new place is made) -> a replayed `clientRequestId` -> the store must be open -> the store's per-network limit per
 * hour -> the live cap -> a random 4-digit code (5 attempts). Every refusal is a `LobbyRefusal`; the transaction
 * stays usable after one.
 */
export async function checkIn(tx: Tx, input: CheckInInput, opts?: { randomCode?: () => string }): Promise<CheckInResult> {
  if (Array.isArray(input.lines) && input.lines.length > 0) throw lobbyRefusal('LOBBY_ORDER_AHEAD_OFF', 'lines sent');
  if (typeof input.deviceHash !== 'string' || input.deviceHash.length === 0 || typeof input.ipHash !== 'string' || input.ipHash.length === 0) {
    throw lobbyRefusal('LOBBY_BAD_INPUT', 'missing hash');
  }
  const requestId = input.clientRequestId ?? null;
  if (requestId !== null && (typeof requestId !== 'string' || requestId.length === 0 || requestId.length > MAX_REQUEST_ID)) {
    throw lobbyRefusal('LOBBY_BAD_INPUT', 'request id');
  }
  const { orgId, storeId } = input;
  // T-741 S2: the store row is read (and locked) first: it carries this store's party max, network limit and wait limit. It serialises one store's check-ins, as the live cap already needed.
  const store = await lobbyRepo.getLobbyStore(tx, orgId, storeId, LOBBY_POS_STALE_MINUTES, true);
  const party = cleanParty(input, store?.partyMax ?? LOBBY_PARTY_CEILING);

  const mine = await lobbyRepo.findLiveByDevice(tx, orgId, storeId, input.deviceHash);
  if (mine) {
    if (!mine.stale) {
      return { entryId: mine.id, code: mine.code, status: mine.status, partiesAhead: await lobbyRepo.partiesAhead(tx, orgId, mine.id), created: false };
    }
    await closeAndExpireClaims(tx, orgId, mine.id, 'expired');
  }
  if (requestId !== null) {
    const same = await lobbyRepo.findByClientRequestId(tx, orgId, storeId, input.deviceHash, requestId);
    if (same) {
      return { entryId: same.id, code: same.code, status: same.status, partiesAhead: await lobbyRepo.partiesAhead(tx, orgId, same.id), created: false };
    }
  }

  const closed = lobbyClosedCode(store);
  if (closed !== null || !store) throw lobbyRefusal(closed ?? 'LOBBY_DISABLED', LOBBY_CLOSED_RAW[closed ?? 'LOBBY_DISABLED']); // `!store` is already `closed`; it only narrows the type
  if ((await lobbyRepo.countFromIp(tx, orgId, storeId, input.ipHash, 60)) >= store.checkinsPerIpHour) throw lobbyRefusal('LOBBY_IP_LIMIT', 'network limit');
  if ((await lobbyRepo.countLive(tx, orgId, storeId)) >= store.maxLiveEntries) throw lobbyRefusal('LOBBY_FULL', 'live cap');

  const res = await lobbyRepo.insertEntryWithCode(
    tx,
    {
      orgId,
      storeId,
      source: 'lobby',
      displayName: party.displayName,
      partySize: party.partySize,
      note: party.note,
      phone: null,
      deviceHash: input.deviceHash,
      ipHash: input.ipHash,
      clientRequestId: requestId,
      actedByPersonId: null,
    },
    opts?.randomCode ?? lobbyRepo.randomBookingCode,
    LOBBY_CODE_ATTEMPTS,
  );
  if (res.kind === 'request_taken') throw lobbyRefusal('LOBBY_BAD_INPUT', 'request id already used');
  if (res.kind === 'exhausted') throw lobbyRefusal('LOBBY_NO_CODE', 'every code attempt collided');
  if (res.kind === 'exists') {
    const row = await lobbyRepo.getEntryForUpdate(tx, orgId, res.id);
    if (!row) throw lobbyRefusal('LOBBY_NOT_FOUND');
    return { entryId: row.id, code: row.code, status: row.status, partiesAhead: await lobbyRepo.partiesAhead(tx, orgId, row.id), created: false };
  }
  return { entryId: res.id, code: res.code, status: 'waiting', partiesAhead: await lobbyRepo.partiesAhead(tx, orgId, res.id), created: true };
}

/** Parties ahead of this entry: earlier waiting|called entries of the same store. */
export async function lobbyPartiesAhead(tx: Tx, orgId: string, entryId: string): Promise<number> {
  return lobbyRepo.partiesAhead(tx, orgId, entryId);
}

/**
 * The phone's own place, found by its cookie hash only (never by code or id). A live entry past the store's wait limit is expired here and reported as such
 * (expiry on read). A hand-off link is returned once and cleared; an expired link is cleared and never returned. A stranger gets null.
 */
export async function getMyEntry(tx: Tx, key: MyEntryKey): Promise<MyEntryView | null> {
  const row = await lobbyRepo.findLatestByDevice(tx, key.orgId, key.storeId, key.deviceHash);
  if (!row) return null;
  if ((row.status === 'waiting' || row.status === 'called') && row.stale) {
    await closeAndExpireClaims(tx, key.orgId, row.id, 'expired');
    return viewOf(tx, key.orgId, row, 'expired', null);
  }
  let handoffUrl: string | null = null;
  if (row.handoffUrl !== null) {
    handoffUrl = row.handoffLive ? row.handoffUrl : null;
    await lobbyRepo.clearHandoff(tx, key.orgId, row.id);
  }
  return viewOf(tx, key.orgId, row, row.status, handoffUrl);
}

/** The diner leaves the line. Only the owning cookie can; a closed entry (seated, cancelled, removed, expired) cannot be cancelled. */
export async function cancelMyEntry(tx: Tx, key: MyEntryKey): Promise<{ entryId: string; status: 'cancelled' }> {
  const row = await lobbyRepo.findLatestByDevice(tx, key.orgId, key.storeId, key.deviceHash);
  if (!row) throw lobbyRefusal('LOBBY_NOT_FOUND');
  if (row.status !== 'waiting' && row.status !== 'called') throw lobbyRefusal('LOBBY_ENTRY_CLOSED');
  await closeAndExpireClaims(tx, key.orgId, row.id, 'cancelled');
  return { entryId: row.id, status: 'cancelled' };
}
