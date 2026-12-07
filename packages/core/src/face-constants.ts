/**
 * The few face clock-in numbers that the clock TABLET and the server must agree on and that are properties of the detector, not business policy (T-659 S4). A leaf with no imports,
 * so the tablet (which may not import the domain) and the domain read the SAME number.
 */
/** The detector-confidence floor for an enrolment capture (0 to 1). A clock-in below it is never refused; an enrolment capture is. */
export const ENROLMENT_MIN_QUALITY = 0.7;
/** Enrolment takes at least this many captures. */
export const ENROLMENT_CAPTURES_MIN = 3;
/** Enrolment takes at most this many captures. */
export const ENROLMENT_CAPTURES_MAX = 5;
