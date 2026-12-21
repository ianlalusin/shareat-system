/**
 * T-334 slice 1 — the theme preference, resolved server-side so the FIRST PAINT is already right.
 *
 * ⭐ **The defect this exists to fix (ADR-013, Ian 2026-09-19):** v2 follows the operating system
 * into dark mode and v1 never did. `tailwind.config.ts` declared no `darkMode` key at all, so
 * Tailwind sat on its default `media` strategy — nobody chose OS-following, it was inherited by
 * omission. A viewer with no cookie now gets **light**, whatever their OS says.
 *
 * ⛔ **Deliberately dependency-free**, exactly like `sidebar-state.ts` (T-234): no React, no
 * `next/navigation`, no `next/headers`. This is the one module both a server file (`layout.tsx`,
 * via `cookies()`) and a client file (the toggle, later) can import without dragging the other's
 * runtime in — and it is statically imported by a unit test, so it must stay far from anything
 * transitively reaching `@shareat/db` or `@shareat/domain`.
 *
 * ⚠️ **Why a cookie and not `prefers-color-scheme`:** the value has to be correct in the first
 * server-rendered paint, before any JS runs, or the "no flash, no layout shift" invariant breaks —
 * the same reason `AppShell` reads the sidebar cookie server-side rather than measuring in an
 * effect. A media query cannot be read on the server.
 */

/**
 * ⛔ Exactly two values. There is deliberately **no `auto`/`system`** — that would reintroduce
 * OS-following through the back door, which is the whole defect.
 */
export type Theme = 'light' | 'dark';

export const THEME_COOKIE_NAME = 'shareat_theme';
export const THEME_COOKIE_MAX_AGE = 60 * 60 * 24 * 365;

export function parseTheme(raw: string | undefined | null): Theme {
  return raw === 'dark' ? 'dark' : 'light';
}

/** Client-side display preference write (not httpOnly, carries no security weight — matches `writeSidebarStateCookie`). */
export function writeThemeCookie(theme: Theme): void {
  if (typeof document === 'undefined') return;
  const secure = typeof window !== 'undefined' && window.location.protocol === 'https:' ? '; Secure' : '';
  document.cookie = `${THEME_COOKIE_NAME}=${theme}; Path=/; Max-Age=${THEME_COOKIE_MAX_AGE}; SameSite=Lax${secure}`;
}
