/**
 * The PIN sign-in numbers, defined ONCE (W-10, wiring audit 2026-12-14).
 *
 * A db-free LEAF with no imports: the server (auth, db) and the POS tablet's browser code import it, so the tablet's form
 * and the server's lockout can never disagree. Do not import anything here.
 */

/** A staff PIN is exactly this many digits. */
export const PIN_DIGITS = 6;
/** The Employee ID a POS tablet takes is the number of the badge code, 1 to this many digits. */
export const TABLET_EMPLOYEE_ID_MAX_DIGITS = 3;

/** T-464: this many wrong PINs for one Employee ID, within the window below, pause that ID. */
export const STAFF_CODE_MISS_THRESHOLD = 5;
export const STAFF_CODE_MISS_WINDOW_SECONDS = 300;
export const STAFF_CODE_LOCK_COOLDOWN_SECONDS = 300;
