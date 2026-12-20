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

/** T-761: wrong PINs for ONE claimed Employee ID at a store, across the clock and the till together, in a rolling 24 hours, before checking for that ID stops. A security value, like the numbers above. */
export const PIN_DAY_MISS_CEILING = 20;
/** How long that stop lasts before it lifts by itself (a manager can clear it sooner). */
export const PIN_DAY_STOP_MINUTES = 1440;

/** T-761 S2: the one sentence for a PIN that is too easy to guess. */
export const EASY_PIN_SENTENCE = 'Choose a PIN that is harder to guess.';

/**
 * T-761 S2: true for a six-digit PIN that is one digit repeated, or a run where each digit is one more (or one less) than the one before it, with no wrap-around
 * (123456, 654321, 012345, 987654). Anything that is not exactly six digits is not judged here: the length rule owns that.
 */
export function isEasyPin(pin: string): boolean {
  if (pin.length !== PIN_DIGITS || ![...pin].every((c) => c >= '0' && c <= '9')) return false;
  const d = [...pin].map(Number);
  const steps = d.slice(1).map((x, i) => x - d[i]!);
  return steps.every((s) => s === 0) || steps.every((s) => s === 1) || steps.every((s) => s === -1);
}

/** The staff number a typed Employee ID names, without leading zeros (`007` and `7` are one person): the part of the throttle keys below. */
export const staffNumberKey = (typedDigits: string): string => String(Number(typedDigits));
/** T-761: the throttle key of ONE claimed Employee ID at the clock (5 wrong in 5 minutes pause it). Its own key, so it never touches the till's bucket for the same person. */
export const clockIdBucketKey = (n: string): string => `CLOCKID-${n}`;
/** T-761: the throttle key of the daily ceiling for one claimed Employee ID, charged by the clock's ID + PIN door AND the till's ID + PIN sign-in. */
export const pinDayBucketKey = (n: string): string => `PINDAY-${n}`;
