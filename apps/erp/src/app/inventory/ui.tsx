/**
 * T-674 batch 2 - the few pieces every Inventory list page shares, so the twelve pages read the same way:
 * the row name link (T-786: it covers its whole row) and the quiet row of secondary links under the header. Server-renderable; no hooks.
 */
import Link from 'next/link';
import type { ReactNode } from 'react';
import { ROW_LINK_STRETCH } from '@/components/ui/Table';

/** A row's name: the way into the record (44px tap height on a phone, the same on a laptop so the row never grows past ~52px). */
export const NAME_LINK = 'inline-flex min-h-11 items-center font-semibold underline-offset-4 hover:underline';

export function NameLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link href={href} data-row-link="" className={`${NAME_LINK} ${ROW_LINK_STRETCH}`}>
      {children}
    </Link>
  );
}

/** Secondary links (back, sibling screens) in one quiet row under the header. */
export function LinkRowBar({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">{children}</div>;
}

/** `?tab=` is read through a closed set: anything else is the fallback, so an old or hand-typed URL still lands on a real tab. */
export function pickTab<K extends string>(raw: string | undefined, keys: readonly K[], fallback: K): K {
  return keys.find((k) => k === raw) ?? fallback;
}
