/**
 * Every hard-coded lobby limit, defined ONCE (W-03, wiring audit 2026-12-14).
 *
 * A db-free LEAF (in core so client code may import it) with no imports: the domain (checkin, refusal), the customer server (cookie, rate limit) and the customer
 * browser code (lobby-view, via `@shareat/core/lobby-limits`) all read these. Do not import anything here.
 */

// T-741 S2: the check-ins per network per hour, the wait limit (hours) and the largest party are now per-store settings (`lobby_stores`), edited in the ERP lobby panel.
// What stays here is a technical, security or format value, each with its reason.
/** Technical: booking-code attempts IN TOTAL (first try + 4 retries) before the diner is sent to the counter. */
export const LOBBY_CODE_ATTEMPTS = 5;
/** Technical (POS heartbeat): the diner side refuses when POS has not stamped `pos_seen_at` within this many minutes. */
export const LOBBY_POS_STALE_MINUTES = 5;

/** Security (in-memory anti-abuse): diner reads (my place, store screen): this many per client address per window. */
export const LOBBY_READ_LIMIT = 60;
export const LOBBY_READ_WINDOW_MS = 60_000;

/** Format: these four mirror the lobby_entries CHECKs. */
export const LOBBY_NAME_MAX = 40;
export const LOBBY_NOTE_MAX = 60;
export const LOBBY_PARTY_MIN = 1;
/** Format: the database ceiling of a lobby party (lobby_entries.party_size and lobby_stores.party_max), and what a store with no lobby row uses. The store's own largest party is `lobby_stores.party_max`. */
export const LOBBY_PARTY_CEILING = 30;
