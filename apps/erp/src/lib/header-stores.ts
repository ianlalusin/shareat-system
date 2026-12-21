/**
 * T-711 - the stores the top-bar switcher offers. It is now the ONLY viewing-store switcher, so it must reach every store a page can show:
 * closed stores too (cash, stock and money screens are still worked for a closed branch), and every store for an org-wide role (never store-filtered
 * on a read, same rule as `storePageScope`). Open stores come first so the default is an open one. Presentation only: each page and the domain check scope again.
 */
import { asc, eq } from 'drizzle-orm';
import type { Actor } from '@shareat/auth';
import { schema, type Tx } from '@shareat/db';
import { scopedStores } from '../app/reports/lib';
import { isOrgWideRole } from './can-read-at-store';

export async function headerStoresFor(tx: Tx, actor: Actor): Promise<{ id: string; name: string; isActive: boolean }[]> {
  const all = await tx
    .select({ id: schema.stores.id, name: schema.stores.name, isActive: schema.stores.isActive })
    .from(schema.stores)
    .where(eq(schema.stores.orgId, actor.orgId))
    .orderBy(asc(schema.stores.name));
  const held = (await isOrgWideRole(tx, actor)) ? null : new Set((await scopedStores(tx, actor, { includeRetired: true })).stores.map((s) => s.id));
  const mine = all.filter((s) => held === null || held.has(s.id));
  return [...mine.filter((s) => s.isActive), ...mine.filter((s) => !s.isActive)].map(({ id, name, isActive }) => ({ id, name, isActive }));
}
