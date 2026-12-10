'use client';
/**
 * UX batch §6b: ONE store selector in the header, built on the kit's StorePicker. Picking a store reloads the current page with ?store=<id> and the choice is
 * remembered app-wide (cookie, path /). Pages that have no store simply ignore it; scope is still enforced by every page and the domain.
 */
import { useEffect } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import { StorePicker } from '@/components/ui/StorePicker';
import { ACTIVE_STORE_COOKIE } from '@/lib/active-store';

export function HeaderStorePicker({ stores, initialId }: { readonly stores: { id: string; name: string }[]; readonly initialId: string }) {
  const pathname = usePathname();
  const sp = useSearchParams();
  const fromUrl = sp.get('store');
  const currentId = fromUrl && stores.some((s) => s.id === fromUrl) ? fromUrl : initialId;
  useEffect(() => {
    document.cookie = `${ACTIVE_STORE_COOKIE}=${currentId}; path=/; max-age=31536000; samesite=lax`;
  }, [currentId]);
  const params: Record<string, string> = {};
  sp.forEach((v, k) => {
    if (k !== 'store' && k !== 'ok' && k !== 'error') params[k] = v;
  });
  return <StorePicker stores={stores} currentId={currentId} basePath={pathname} params={params} />;
}
