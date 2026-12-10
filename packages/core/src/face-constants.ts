/**
 * The few face clock-in numbers that the clock TABLET and the server must agree on and that are properties of the detector, not business policy (T-659 S4). A leaf with no imports,
 * so the tablet (which may not import the domain) and the domain read the SAME number.
 */
/** How long a parked face inbox document may live before the Firestore TTL policy (and the server backstop sweep) deletes it, decided or not. The rules cap it at 30 days. */
export const FACE_INBOX_TTL_DAYS = 14;
/** T-659 S4 fix pass: a face event may be deferred (throttle pause, no key yet) for at most this long, measured from when it reached the inbox; then it is quarantined. */
export const FACE_DEFER_MAX_MS = 24 * 60 * 60 * 1000;
/** The detector-confidence floor for an enrolment capture (0 to 1). A clock-in below it is never refused; an enrolment capture is. */
export const ENROLMENT_MIN_QUALITY = 0.7;
/** Enrolment takes at least this many captures. */
export const ENROLMENT_CAPTURES_MIN = 3;
/** Enrolment takes at most this many captures. */
export const ENROLMENT_CAPTURES_MAX = 5;
