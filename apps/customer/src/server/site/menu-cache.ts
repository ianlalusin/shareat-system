import 'server-only';
import { SITE_MENU_CACHE_MS } from '@shareat/core/site-limits';
import { withSitePrincipal } from '@shareat/db';
import { loadSiteMenuSource, type SiteMenuSource } from '@shareat/domain';

const cache = new Map<string, { readonly until: number; readonly source: Promise<SiteMenuSource> }>();

/** One load per store per window, shared by concurrent requests; a failed load is not kept. */
export function cachedMenuSource(orgId: string, storeId: string): Promise<SiteMenuSource> {
  const key = `${orgId}:${storeId}`;
  const now = Date.now();
  const hit = cache.get(key);
  if (hit && now < hit.until) return hit.source;
  const source = withSitePrincipal(orgId, { storeId }, (tx) => loadSiteMenuSource(tx, orgId, storeId));
  cache.set(key, { until: now + SITE_MENU_CACHE_MS, source });
  source.catch(() => {
    if (cache.get(key)?.source === source) cache.delete(key);
  });
  return source;
}

export const siteMenuCacheTestControl = { reset: (): void => cache.clear() };
