'use client';

/**
 * T-672 S1 - the store picker (spec S1): up to 4 stores = a side-by-side segmented pill; 5 or more = one dropdown showing the current store, with a search box
 * once the list passes 8. On a phone the pill is always a dropdown. The page remembers the last store (RememberStore), so this only has to navigate.
 */
import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';

export const PILL_MAX = 4;
export const SEARCH_MIN = 9;

export interface StorePickerProps {
  stores: { id: string; name: string }[];
  currentId: string;
  tab: string;
}

const hrefOf = (id: string, tab: string): string => `/menu?store=${id}&tab=${tab}`;

export function StorePicker({ stores, currentId, tab }: StorePickerProps) {
  const router = useRouter();
  const [find, setFind] = useState('');
  if (stores.length < 2) return null;
  const pill = stores.length <= PILL_MAX;
  const needle = find.trim().toLowerCase();
  const shown = stores.filter((s) => s.id === currentId || needle === '' || s.name.toLowerCase().includes(needle));
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <span className="text-muted">Store</span>
      {pill && (
        <nav aria-label="Store" className="hidden rounded-full border border-surface-border bg-canvas p-0.5 sm:inline-flex">
          {stores.map((s) =>
            s.id === currentId ? (
              <span key={s.id} aria-current="page" className="inline-flex min-h-10 items-center rounded-full bg-ink px-4 font-semibold text-surface">
                {s.name}
              </span>
            ) : (
              <Link key={s.id} href={hrefOf(s.id, tab)} className="inline-flex min-h-10 items-center rounded-full px-4 font-semibold hover:bg-surface">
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
        onChange={(e) => router.push(hrefOf(e.target.value, tab))}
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
