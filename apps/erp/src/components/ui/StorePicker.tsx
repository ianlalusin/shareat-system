'use client';

/**
 * StorePicker - the T-674 kit's store chooser (was the T-672 menu picker): up to 4 stores = a side-by-side segmented pill; 5 or more = one dropdown showing the
 * current store, with a search box once the list reaches 9. On a phone it is always a dropdown. With `remember` it also remembers the last store (RememberStore).
 * It builds the link from plain data (`basePath`, `param`, `params`) because a client component cannot be handed a function from a server page.
 */
import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { RememberStore } from './RememberStore';

export const PILL_MAX = 4;
export const SEARCH_MIN = 9;

export interface StorePickerProps {
  stores: { id: string; name: string }[];
  currentId: string;
  /** The page the picker lives on, e.g. "/menu". */
  basePath: string;
  /** Query parameter that carries the store id (default "store"). */
  param?: string;
  /** Other query parameters kept when the store changes (e.g. the open tab). */
  params?: Record<string, string>;
  /** Cookie name that remembers the last store; the page reads it when no store is in the URL. */
  remember?: string;
}

export function StorePicker({ stores, currentId, basePath, param = 'store', params = {}, remember }: StorePickerProps) {
  const hrefOf = (id: string): string => `${basePath}?${new URLSearchParams({ [param]: id, ...params }).toString()}`;
  const router = useRouter();
  const [find, setFind] = useState('');
  if (stores.length < 2) return null;
  const pill = stores.length <= PILL_MAX;
  const needle = find.trim().toLowerCase();
  const shown = stores.filter((s) => s.id === currentId || needle === '' || s.name.toLowerCase().includes(needle));
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      {remember && <RememberStore storeId={currentId} cookie={remember} path={basePath} />}
      <span className="text-muted">Store</span>
      {pill && (
        <nav aria-label="Store" className="hidden rounded-full border border-surface-border bg-canvas p-0.5 sm:inline-flex">
          {stores.map((s) =>
            s.id === currentId ? (
              <span key={s.id} aria-current="page" className="inline-flex min-h-10 items-center rounded-full bg-ink px-4 font-semibold text-surface">
                {s.name}
              </span>
            ) : (
              <Link key={s.id} href={hrefOf(s.id)} className="inline-flex min-h-10 items-center rounded-full px-4 font-semibold hover:bg-surface">
                {s.name}
              </Link>
            ),
          )}
        </nav>
      )}
      {stores.length >= SEARCH_MIN && (
        <input type="search" value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find a store" aria-label="Find a store" className="min-h-11 w-full rounded-[12px] border border-field-border bg-field px-3 text-sm sm:w-auto sm:min-w-48" />
      )}
      <select
        aria-label="Store"
        value={currentId}
        onChange={(e) => router.push(hrefOf(e.target.value))}
        className={`min-h-11 rounded-[12px] border border-field-border bg-field px-3 font-semibold ${pill ? 'sm:hidden' : ''}`}
      >
        {shown.map((s) => (
          <option key={s.id} value={s.id}>
            {s.name}
          </option>
        ))}
      </select>
    </div>
  );
}
