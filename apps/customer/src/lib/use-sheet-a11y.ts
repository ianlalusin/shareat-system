'use client';

import { useEffect, useRef, type RefObject } from 'react';

const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

function focusables(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => !el.hasAttribute('hidden') && el.getAttribute('aria-hidden') !== 'true');
}

/**
 * Keyboard and focus behaviour for a modal sheet (role="dialog" aria-modal): Escape closes it; focus moves into it on open (the element marked `autofocus`, else the first control, else the
 * sheet itself); Tab and Shift+Tab wrap inside it; on close focus goes back to the control that opened it. No dependency, nothing visual. `open` false = hook idle (for a sheet that is
 * mounted only some of the time, pass true while it shows). `ref` is the dialog element; `onClose` may change every render.
 */
export function useSheetA11y(ref: RefObject<HTMLElement | null>, onClose: () => void, open = true): void {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  // Taken while rendering, i.e. before React commits the sheet: an `autoFocus` inside it moves focus during the commit, so by the time an effect runs the opener is no longer the active element.
  const openerRef = useRef<HTMLElement | null>(null);
  if (!open) openerRef.current = null;
  else if (!openerRef.current && typeof document !== 'undefined' && document.activeElement instanceof HTMLElement && document.activeElement !== document.body) openerRef.current = document.activeElement;

  useEffect(() => {
    if (!open) return;
    const root = ref.current;
    if (!root) return;
    const opener = openerRef.current;
    if (!root.hasAttribute('tabindex')) root.setAttribute('tabindex', '-1');
    if (!root.contains(document.activeElement)) (root.querySelector<HTMLElement>('[data-autofocus]') ?? focusables(root)[0] ?? root).focus();

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeRef.current();
        return;
      }
      if (e.key !== 'Tab') return;
      const items = focusables(root);
      if (items.length === 0) {
        e.preventDefault();
        root.focus();
        return;
      }
      const first = items[0]!;
      const last = items[items.length - 1]!;
      const active = document.activeElement;
      if (!root.contains(active) || (e.shiftKey && (active === first || active === root))) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      if (opener?.isConnected) opener.focus();
    };
  }, [open, ref]);
}
