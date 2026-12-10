'use client';
/**
 * DialogActions - T-548 S0. A form's action row (Save, secondary buttons) as the LAST child of the form.
 *
 * Inside a modal (`.erp-dialog-body`, globals.css) it is pinned to the bottom of the scrolling body, edge to edge, so only
 * the middle scrolls. It stays INSIDE the `<form>`: SubmitButton keeps its form's pending state and the check context.
 * Outside a dialog it is a plain right-aligned row.
 *
 * In a CheckedForm the "To save, ..." line renders in this band, above the buttons (the form's own line steps
 * aside, so there is still exactly one live region). In any other form no line is drawn.
 */
import { useContext, useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { CheckContext } from '@/components/forms/context';
import { CheckSummary } from '@/components/forms/CheckSummary';

const useIsomorphicLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

export interface DialogActionsProps {
  readonly children: ReactNode;
  readonly className?: string;
}

/**
 * T-691 S3, the ACTION ROW contract (Ian, 7 Dec 2026): the primary action is the rightmost button, a secondary sits to its left, a
 * destructive one is set apart on the far left, never beside the close X. On a phone the row is full width: 1 button fills it, 2 are
 * 1:1, 3 are 1:1:1 when every label is 10 characters or fewer, else the primary takes a full row on top. At most 3 per row.
 * The roles are read from the buttons themselves (each child is marked `data-act`, the band gets `data-n` / `data-fit`), so authors
 * keep writing `<Button>` / `<SubmitButton>` in any order and the band puts them right (globals.css, "ACTION ROW").
 */
export function markActionRow(band: HTMLElement): void {
  const kids = [...band.children].filter((c): c is HTMLElement => c instanceof HTMLElement && c.matches('button, a'));
  let longest = 0;
  for (const el of kids) {
    const cls = String(el.className);
    const act = el.matches('[type="submit"]') || /\bbg-brand\b/.test(cls) ? 'primary' : /\bborder-danger\b/.test(cls) ? 'danger' : 'secondary';
    if (el.dataset.act !== act) el.dataset.act = act;
    if (!el.classList.contains('erp-icon-btn')) longest = Math.max(longest, (el.textContent ?? '').trim().length);
  }
  const n = String(Math.min(kids.length, 4));
  if (band.dataset.n !== n) band.dataset.n = n;
  const fit = longest <= 10 ? 'short' : 'long';
  if (band.dataset.fit !== fit) band.dataset.fit = fit;
}

export function DialogActions({ children, className }: DialogActionsProps) {
  const ctx = useContext(CheckContext);
  const register = ctx?.registerBand;
  const ref = useRef<HTMLDivElement>(null);
  useIsomorphicLayoutEffect(() => register?.(), [register]);
  useIsomorphicLayoutEffect(() => {
    const band = ref.current;
    if (!band) return;
    markActionRow(band);
    const mo = new MutationObserver(() => markActionRow(band));
    mo.observe(band, { childList: true, subtree: true, characterData: true });
    return () => mo.disconnect();
  }, []);
  return (
    <div ref={ref} data-dialog-actions className={`mt-4 flex flex-wrap items-center justify-end gap-2${className ? ` ${className}` : ''}`}>
      {ctx?.inBand ? <CheckSummary active={ctx.active} summary={ctx.summary} className="w-full text-left" /> : null}
      {children}
    </div>
  );
}
