/**
 * UIUX Dec-19 S3 - the dashboard look (Classic / Compact / Board), kept in a cookie so the first server paint is already right.
 *
 * Dependency-free like `shell/sidebar-state.ts` and `shell/theme-state.ts`: the server page reads it with `cookies()`, the client toggle writes it with `document.cookie`.
 * Anything that is not exactly `compact` or `board` is `classic`, so a stale or hand-edited cookie shows the dashboard as it always was.
 */
export type DashLook = 'classic' | 'compact' | 'board';

export const DASH_LOOK_COOKIE = 'shareat_dash_look';

/** One year, in seconds. */
export const DASH_LOOK_MAX_AGE = 60 * 60 * 24 * 365;

export const DASH_LOOKS: readonly DashLook[] = ['classic', 'compact', 'board'];

export function parseDashLook(raw: string | undefined | null): DashLook {
  return raw === 'compact' || raw === 'board' ? raw : 'classic';
}

/** Client-only plain `document.cookie` write (not httpOnly: a display preference), the same shape as `writeSidebarStateCookie`. */
export function writeDashLookCookie(look: DashLook): void {
  document.cookie = `${DASH_LOOK_COOKIE}=${look}; path=/; max-age=${DASH_LOOK_MAX_AGE}; SameSite=Lax; Secure`;
}

export type SummaryTone = 'ok' | 'warn' | 'danger';

/** Colour never carries a state alone: a tone always prints its word beside the figure. */
export const TONE_WORD: Record<SummaryTone, string> = { ok: 'On track', warn: 'Needs a look', danger: 'Act now' };

export const TONE_CLASS: Record<SummaryTone, string> = { ok: 'text-success', warn: 'text-warning-ink', danger: 'text-danger' };
