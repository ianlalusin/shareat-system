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

/**
 * T-761 (C3, the owner's ruling of 20 Dec 2026): FIVE wrong PINs for ONE claimed Employee ID at a store, across the clock and the till together, stop that ID at both doors until a manager clears
 * it. A correct PIN for that ID at that store resets the count to zero, so honest typos do not add up over a day. A security value, like the numbers above: it stays in code.
 */
export const PIN_DAY_MISS_CEILING = 5;
/** T-761 (C3): after a wrong try for an Employee ID, a try for that same ID within this many seconds is refused WITHOUT being checked (no hash, no charge, the count does not move). */
export const PIN_MISS_WAIT_SECONDS = 5;
/** The sentence for that refusal: the clock, the till and the offline relay all say it, from here. */
export const PIN_MISS_WAIT_SENTENCE = `Wait ${PIN_MISS_WAIT_SECONDS} seconds, then try again.`;
/** The ONE place a wrong-PIN sentence gets its count: "That Employee ID and PIN do not match. 4 tries left." (the number is the server's data; this only words it). */
export const wrongPinSentence = (base: string, triesLeft: number): string => `${base} ${triesLeft} ${triesLeft === 1 ? 'try' : 'tries'} left.`;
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
