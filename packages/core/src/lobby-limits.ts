/**
 * Every hard-coded lobby limit, defined ONCE (W-03, wiring audit 2026-12-14).
 *
 * A db-free LEAF (in core so client code may import it) with no imports: the domain (checkin, refusal), the customer server (cookie, rate limit) and the customer
 * browser code (lobby-view, via `@shareat/core/lobby-limits`) all read these. Do not import anything here.
 */

/** A phone may start this many check-ins per store per hour (closed ones count). */
export const LOBBY_CHECKINS_PER_IP_HOUR = 5;
/** Booking-code attempts IN TOTAL (first try + 4 retries) before the diner is sent to the counter. */
export const LOBBY_CODE_ATTEMPTS = 5;
/** A waiting or called entry expires this long after check-in. The diner's cookie lives the same time. */
export const LOBBY_ENTRY_TTL_HOURS = 3;
/** The diner side refuses when POS has not stamped `pos_seen_at` within this many minutes. */
export const LOBBY_POS_STALE_MINUTES = 5;

/** Diner reads (my place, store screen): this many per client address per window. */
export const LOBBY_READ_LIMIT = 60;
export const LOBBY_READ_WINDOW_MS = 60_000;

export const LOBBY_NAME_MAX = 40;
export const LOBBY_NOTE_MAX = 60;
export const LOBBY_PARTY_MIN = 1;
export const LOBBY_PARTY_MAX = 30;
/** Most order lines on one check-in (also the cap on option values per line). */
export const LOBBY_LINES_MAX = 20;
