/**
 * T-530a — the POS v2 **server contract** for the tablet's outbox.
 *
 * These are the wire shapes the device queue stores and the server accepts. Nothing here computes
 * anything: the tablet writes a row, the server decides what it means. the old Firebase POS code (POS v1)
 * is what this replaces and is read as requirements only; these names and shapes are the v2 contract.
 */

/** What a till action can be. Anything else is refused before it is stored. */
export type PosEventKind =
  | 'stand.opened'
  | 'lines.added'
  | 'heads.set'
  | 'session.details_set'
  | 'refill.requested'
  | 'line.cancelled'
  | 'discount.added'
  | 'discount.removed'
  | 'discount.applied_to_all'
  | 'charge.added'
  | 'charge.removed'
  | 'reservation.created'
  | 'deposit.taken'
  | 'reservation.seated'
  | 'reservation.status_set'
  | 'session.voided'
  | 'sale.completed';

/** One queued till action, with the device's own sequence number on it. */
export interface PosEvent {
  seq: number;
  /** T-563: the pairing this tablet was bound to when the event was made. Absent only on a pre-T-563 row, which is held and never sent. */
  pairingId?: string;
  kind: PosEventKind;
  personId: string;
  occurredAtDevice: string;
  payload: Record<string, unknown>;
  /** T-755 S2: true when the event was made while the acting person came from the offline switch. Stored on the row when queued, never recomputed at send time; an online event carries no field. */
  offlineActor?: true;
}

/** A new event before the outbox gives it a `seq`. */
export type NewPosEvent = Omit<PosEvent, 'seq' | 'pairingId'>;

/**
 * What the server did with one event.
 * - `applied` — it changed state;
 * - `duplicate` — already had it;
 * - `conflict` — it contradicted something the server already knows (a head set on a moved table);
 * - `quarantined` — accepted into the queue but set aside for a human;
 * - `retry` — not decided yet; the device must send it again later.
 */
export type PosEventResultStatus = 'applied' | 'duplicate' | 'conflict' | 'quarantined' | 'retry';

export interface PosEventResult {
  seq: number;
  status: PosEventResultStatus;
  error?: string;
  storedKind?: string;
}

/** What the caller's network function returns for one `POST /api/pos/events`. */
export type SendOutcome =
  | { kind: 'ok'; stateVersion: number; results: PosEventResult[] }
  | { kind: 'http'; status: number; code?: string; message?: string } // 400, 401, 409 (`code` POS_PAIRING_MISMATCH: made under another store), 413, 415, 5xx...
  | { kind: 'network' }; // no connection / timeout

/** The last good menu + settings the tablet can sell from offline. */
export interface CachedSnapshot {
  body: unknown;
  etag: string;
  fetchedAtMs: number;
  /** ISO time the menu next changes: a 304 refreshes it from `x-next-change-at` (T-559); falls back to the body's own. */
  nextChangeAt?: string | null;
}

/** An opaque PIN-verifier record, created by T-526. Stored and returned as-is; never computed here. */
export interface StoredVerifier {
  personId: string;
  employeeId: string;
  salt: string;
  hash: string;
  iterations: number;
  createdAtMs: number;
}

/** Why a drain stopped, and what it did before it did. */
export interface DrainReport {
  stopped: 'empty' | 'retry' | 'http' | 'network';
  status?: number;
  /** DEF-985: the server's own refusal sentence (the answer's `error`, or the first `retry` result's), so the screen can say why sending stopped. */
  message?: string;
  sent: number;
  removed: number;
  conflicts: PosEventResult[];
  stateVersion: number | null;
  /** T-563: pairings whose events the server refused to take under the current store (they stay in the outbox). */
  heldOrigins: string[];
  /** T-755 S2: the server's own sentence for a refused pairing (the 409's `error`), so the screen can say why those sales are held. */
  heldMessage?: string;
}

/** The server's code when a batch was made under another store than the tablet is paired to now (T-563). */
export const POS_PAIRING_MISMATCH = 'POS_PAIRING_MISMATCH';
