/**
 * The detector-confidence floor for an ENROLMENT capture, and how many captures an enrolment takes (T-659 S4, the new enrolment screen: "quality check"; spec "3-5 captures").
 * These are properties of the on-device face detector (its own score, 0 to 1), the same kind of fact as the embedding's length, not a policy a business tunes; so they are named
 * constants and not business rules. They live in `@shareat/core/face-constants` because the clock TABLET (which may not import the domain) must read the SAME numbers; this file only
 * re-exports them, and exists so the S1 guard that keeps threshold-like literals out of face.ts / face-clock.ts keeps meaning what it says.
 */
export { ENROLMENT_CAPTURES_MAX, ENROLMENT_CAPTURES_MIN, ENROLMENT_MIN_QUALITY } from '@shareat/core/face-constants';
