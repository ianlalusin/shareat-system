'use client';
/**
 * UX batch §6b: ONE store selector in the header, built on the kit's StorePicker. Picking a store reloads the current page with ?store=<id> and the choice is
 * remembered app-wide (cookie, path /). Pages that have no store simply ignore it; scope is still enforced by every page and the domain.
 *
 * T-764: on a screen that can show several stores (`ALL_STORES_ROUTES`) the list starts with "All stores" (`?store=all`). On every other screen the option is
 * absent and the picker names the single store the screen is using, so the top bar always says what the screen shows. The cookie is built by `activeStoreCookie`
 * (active-store.ts owns it); choosing "All stores" keeps the last single store behind it.
 */
import { useEffect } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import { StorePicker } from '@/components/ui/StorePicker';
import { activeStoreCookie, ALL_STORES, offersAllStores } from '@/lib/active-store';

export function HeaderStorePicker({
  stores,
  initialId,
  initialAll = false,
  chosen = true,
  orgWide = false,
}: {
  readonly stores: { id: string; name: string }[];
  /** The remembered single store (the first store when none is remembered). */
  readonly initialId: string;
  /** The remembered choice is "All stores". */
  readonly initialAll?: boolean;
  /** Something is remembered at all; when nothing is, a screen that can show every store shows every store, as it always did. */
  readonly chosen?: boolean;
  /** The viewer covers the whole organisation (the dashboard and reports offer "All stores" only to them). */
  readonly orgWide?: boolean;
}) {
  const pathname = usePathname();
  const sp = useSearchParams();
  const fromUrl = sp.get('store');
  const urlAll = fromUrl === ALL_STORES;
  const urlSingle = fromUrl && stores.some((s) => s.id === fromUrl) ? fromUrl : undefined;
  const lastSingle = urlSingle ?? initialId;
  const offered = offersAllStores(pathname, orgWide, stores.length);
  const wantsAll = urlAll || (!urlSingle && (initialAll || !chosen));
  const currentId = offered && wantsAll ? ALL_STORES : lastSingle;
  useEffect(() => {
    // Remember only what the viewer asked for: a store or "All stores" in the URL. A page load that names nothing leaves the memory as it was.
    if (urlAll || urlSingle) document.cookie = activeStoreCookie({ all: urlAll, storeId: lastSingle });
  }, [urlAll, urlSingle, lastSingle]);
  const params: Record<string, string> = {};
  sp.forEach((v, k) => {
    if (k !== 'store' && k !== 'ok' && k !== 'error') params[k] = v;
  });
  const list = offered ? [{ id: ALL_STORES, name: 'All stores' }, ...stores] : stores;
  return <StorePicker stores={list} currentId={currentId} basePath={pathname} params={params} />;
}
