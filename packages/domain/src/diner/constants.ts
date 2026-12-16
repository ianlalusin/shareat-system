/**
 * T-721 - the diner table join's SECURITY LIMITS and FILE FORMATS, in ONE file. None of these is a business value (a business value is a rule an admin sets, and lives
 * in the registry: `customer.app_enabled`, `customer.join_code_hours`); they are what keeps a guessed code and a forged link out, and the shape of the code and the link.
 * Changing one is a code change with a test, never a setting.
 */

/** A table code: six characters from this alphabet (no I, O, 0, 1: they read as each other on a printed slip). */
export const DINER_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const DINER_CODE_LENGTH = 6;
/** The migration's CHECK says the same. */
export const DINER_CODE_SHAPE = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/;
/** How many fresh codes are tried when one collides with a live code of the organisation. */
export const DINER_CODE_ATTEMPTS = 12;

/** Wrong tries counted per client address (an IPv6 address by its /64) in the window. Only a wrong code counts. */
export const DINER_WRONG_TRIES_PER_IP = 40;
/** Wrong tries counted per code value in the window (a code being guessed from many addresses). */
export const DINER_WRONG_TRIES_PER_CODE = 30;
export const DINER_WRONG_TRIES_WINDOW_MS = 10 * 60 * 1000;
/** Wrong CODE tries counted across ALL addresses in the same window. At this many, joining by code pauses until the window ends (a QR join is unaffected). */
export const DINER_WRONG_TRIES_GLOBAL = 1000;
/** What a diner reads while code joins are paused. It names the way round it: the QR, or a server. */
export const DINER_CODE_JOINS_PAUSED_SENTENCE = 'Joining by code is paused for a few minutes. Scan the QR on your table slip, or ask a server.';

/** The QR token: base64url(JSON) + '.' + the first 16 bytes of the HMAC-SHA256, base64url. */
export const DINER_QR_MAC_BYTES = 16;
/** The keyed secret must be at least this long (a shorter one counts as not configured: fail closed). */
export const DINER_SECRET_MIN_LENGTH = 32;
/** A QR token longer than this is refused unread. */
export const DINER_QR_TOKEN_MAX = 600;

/** Privacy: a closed table's participant hashes are nulled after this many hours (the lobby purge uses the same 24). */
export const DINER_PURGE_AFTER_HOURS = 24;

/** The diner's session cookie lives this long at most (the table's own code expiry is checked on every call as well). */
export const DINER_SESSION_COOKIE_MAX_SECONDS = 12 * 60 * 60;
/** The device cookie: 32 random bytes, kept 180 days so a returning diner keeps their slot. */
export const DINER_DEVICE_COOKIE_MAX_SECONDS = 180 * 24 * 60 * 60;

/** T-731: the longest a diner's note and name may be (the migration's CHECKs say the same). */
export const DINER_FEEDBACK_SUGGESTION_MAX = 1000;
export const DINER_FEEDBACK_NAME_MAX = 80;
