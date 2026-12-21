'use client';

/**
 * Light ("SharEat Warm") <-> Dark ("Grill Night") toggle with a circular View Transitions API reveal
 * centered on the toggle button. Persists to the `shareat_theme` cookie so SSR matches on next load.
 * Falls back cleanly to an instant swap when reduced motion is enabled or View Transitions is unavailable.
 */
import { useState, type MouseEvent } from 'react';
import { writeThemeCookie, type Theme } from './theme-state';
import { FOCUS_RING } from './sidebar-state';

type DocumentWithVT = Document & {
  startViewTransition?: (cb: () => void) => { ready: Promise<void> };
};

export function ThemeToggle({ initial }: { initial: Theme }) {
  const [theme, setTheme] = useState<Theme>(initial);

  function apply(next: Theme) {
    document.documentElement.setAttribute('data-theme', next);
    writeThemeCookie(next);
    setTheme(next);
  }

  function onClick(e: MouseEvent<HTMLButtonElement>) {
    // read the live attribute, not state: the phone drawer and the desktop bar each mount a toggle, so state can be stale after a resize
    const next: Theme = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    const reduced = typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const doc = document as DocumentWithVT;

    if (!doc.startViewTransition || reduced) {
      apply(next);
      return;
    }

    const rect = e.currentTarget.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    const endRadius = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y));

    const vt = doc.startViewTransition(() => {
      const root = document.documentElement;
      root.style.transition = 'none';
      apply(next);
      void root.offsetWidth;
      requestAnimationFrame(() => {
        root.style.transition = '';
      });
    });

    vt.ready.then(() => {
      document.documentElement.animate(
        { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${endRadius}px at ${x}px ${y}px)`] },
        { duration: 520, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', pseudoElement: '::view-transition-new(root)' },
      );
    }).catch(() => undefined);
  }

  const label = theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode';
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      data-erp-size="free"
      className={`inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-surface-border bg-surface text-ink hover:bg-canvas motion-safe:transition-transform motion-safe:active:scale-95 ${FOCUS_RING}`}
    >
      {theme === 'dark' ? (
        <svg viewBox="0 0 24 24" width={20} height={20} fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="4" />
          <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l1.41-1.41M19.07 4.93l1.41 1.41" />
        </svg>
      ) : (
        <svg viewBox="0 0 24 24" width={20} height={20} fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
        </svg>
      )}
    </button>
  );
}
