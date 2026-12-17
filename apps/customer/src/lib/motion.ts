/**
 * T-731 - the diner app's motion kit (Ian, 15 Dec 2026: "add a nice animation to all customer facing ux"). CSS only, no dependency.
 *
 * Each name below is a class defined in `src/app/globals.css`, and every one of them lives inside `@media (prefers-reduced-motion: no-preference)`: a phone set to reduce motion gets the
 * end state at once and nothing moves. Rules the CSS keeps (pinned by `src/lib/__tests__/motion.test.ts`): 150 to 300 ms, ease-out, `transform` and `opacity` only.
 * Use these from a screen instead of writing a new animation; for a one-off hover or press, Tailwind's `transition` with `motion-reduce:transition-none` is the other accepted form.
 */
export const MOTION = {
  /** A star that was just tapped: a small scale-up and settle. 180 ms. */
  starPop: 'motion-star-pop',
  /** A card or sheet entering from below. 280 ms. */
  sheetUp: 'motion-sheet-up',
  /** The success check: scales in from nothing. 260 ms. */
  checkPop: 'motion-check-pop',
  /** A late arrival (the Google review link): fades in after a short pause. 300 ms. */
  fadeIn: 'motion-fade-in',
  /** T-738 S1: a wrong PIN: the boxes shake once. 220 ms. */
  shake: 'motion-shake',
  /** T-738 S1: the cart bar when its count changes: a 4 px lift and settle. 200 ms. Give it a key so it replays. */
  bump: 'motion-bump',
} as const;

export type MotionName = keyof typeof MOTION;

/** The longest and shortest any motion in the kit may run, in milliseconds. */
export const MOTION_MIN_MS = 150;
export const MOTION_MAX_MS = 300;

/** T-738 S1: how long each row waits behind the one above it in a list that appears at once (visual only: a tap is never held up). */
export const STAGGER_STEP_MS = 40;
export const STAGGER_MAX_ROWS = 5;

/** Inline style for row `i` of a list that uses `motion-item`: a small stepped delay, capped so a long list does not crawl. Extends the kit; it is not a second one. */
export function stagger(i: number): { animationDelay: string } {
  return { animationDelay: `${Math.min(Math.max(0, Math.floor(i)), STAGGER_MAX_ROWS) * STAGGER_STEP_MS}ms` };
}
