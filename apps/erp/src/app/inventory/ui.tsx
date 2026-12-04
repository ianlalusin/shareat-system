/**
 * T-674 batch 2 - the few pieces every Inventory list page shares, so the twelve pages read the same way:
 * the store picker (kit StorePicker, remembers nothing, keeps the page's other query values), the row name link, the visible "Open" action,
 * and the quiet row of secondary links under the header. Server-renderable; no hooks.
 */
import Link from 'next/link';
import type { ReactNode } from 'react';
import { StorePicker } from '@/components/ui';

/** A row's name: the way into the record (44px tap height on a phone, the same on a laptop so the row never grows past ~52px). */
export const NAME_LINK = 'inline-flex min-h-11 items-center font-semibold underline-offset-4 hover:underline';
/** The visible row action: Open / Edit as a quiet pill. */
export const OPEN_LINK = 'inline-flex min-h-11 items-center rounded-full border border-surface-border bg-surface px-4 text-sm font-semibold text-ink hover:bg-canvas';

export function NameLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link href={href} className={NAME_LINK}>
      {children}
    </Link>
  );
}

export function OpenLink({ href, label, name }: { href: string; label: string; name: string }) {
  return (
    <Link href={href} aria-label={`${label} ${name}`} className={OPEN_LINK}>
      {label}
    </Link>
  );
}

/** The store chooser every store-scoped Inventory page puts under its header. */
export function StoreBar({ stores, storeId, basePath, params }: { stores: { id: string; name: string }[]; storeId: string; basePath: string; params?: Record<string, string> }) {
  return <StorePicker stores={stores.map((s) => ({ id: s.id, name: s.name }))} currentId={storeId} basePath={basePath} {...(params ? { params } : {})} />;
}

/** Secondary links (back, sibling screens) in one quiet row under the header. */
export function LinkRowBar({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">{children}</div>;
}

/** `?tab=` is read through a closed set: anything else is the fallback, so an old or hand-typed URL still lands on a real tab. */
export function pickTab<K extends string>(raw: string | undefined, keys: readonly K[], fallback: K): K {
  return keys.find((k) => k === raw) ?? fallback;
}
