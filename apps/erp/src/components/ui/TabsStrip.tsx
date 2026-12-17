'use client';

/**
 * TabsStrip - the scrolling part of Tabs (client, because it watches the scroll). A phone scrolls the strip sideways; a fade on the right edge says there is
 * more, and it goes away once the strip is scrolled to its end (or when nothing overflows).
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';

export function TabsStrip({ label, children }: { label: string; children: ReactNode }) {
  const nav = useRef<HTMLElement>(null);
  const [atEnd, setAtEnd] = useState(true);
  useEffect(() => {
    const el = nav.current;
    if (!el) return;
    const measure = () => setAtEnd(el.scrollLeft + el.clientWidth >= el.scrollWidth - 1);
    measure();
    el.addEventListener('scroll', measure, { passive: true });
    window.addEventListener('resize', measure);
    return () => {
      el.removeEventListener('scroll', measure);
      window.removeEventListener('resize', measure);
    };
  }, []);
  return (
    <div className="relative">
      <nav ref={nav} aria-label={label} className="relative flex overflow-x-auto border-b border-surface-border">
        {children}
      </nav>
      {!atEnd && <span data-tabs-fade aria-hidden="true" className="pointer-events-none absolute inset-y-0 right-0 w-8 bg-gradient-to-l from-surface to-transparent md:hidden" />}
    </div>
  );
}
