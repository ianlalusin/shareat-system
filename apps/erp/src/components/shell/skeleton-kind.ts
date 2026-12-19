/**
 * UIUX Dec-19 S1 - which loading outline a route gets. Dependency-free (like `sidebar-state.ts`) so the
 * unit test imports it without React or `next/navigation`; `RouteSkeleton.tsx` calls it with `usePathname()`.
 */
export type SkeletonKind = 'dashboard' | 'table' | 'record' | 'form' | 'plain';

const FORM_LAST_SEGMENTS = new Set(['new', 'hire', 'record', 'upload']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// 16+ id-like characters with at least one digit; a long slug of plain words ("profit-and-loss-statement") has none.
const LONG_ID = /^(?=.*\d)[A-Za-z0-9_-]{16,}$/;
// A dash-joined run with a plain word in it ("2026-12-first-half" is a period slug, not an id).
const HAS_WORD = /(^|[-_])[A-Za-z]{4,}([-_]|$)/;
// Full-screen tools and pre-sign-in pages: none of the table/record/form outlines fit them.
const PLAIN_FIRST_SEGMENTS = new Set(['pos', 'clock', 'sign-in', 'setup']);

export function skeletonKindFor(pathname: string): SkeletonKind {
  const segments = pathname.split('?')[0]!.split('/').filter(Boolean);
  if (segments.length === 0) return 'dashboard';
  if (PLAIN_FIRST_SEGMENTS.has(segments[0]!)) return 'plain';
  if (FORM_LAST_SEGMENTS.has(segments[segments.length - 1]!)) return 'form';
  if (segments.some((s) => UUID.test(s) || (LONG_ID.test(s) && !HAS_WORD.test(s)))) return 'record';
  return 'table';
}
