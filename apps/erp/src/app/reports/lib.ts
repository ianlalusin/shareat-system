/**
 * The gate for the financial reports — DEF-064.
 *
 * ## ⛔ What was wrong
 *
 * Both report pages called neither `requireSession()` nor `authorize()`, read straight off
 * `getDb()` (which sets no RLS principal) over a superuser connection, and took the ORG from the
 * query string — validated only as "an active org that exists", which is an existence check, not
 * an authorization check. `GET /reports/trial-balance?org=<uuid>` returned any organisation's full
 * trial balance to a visitor with no session at all, and the org picker enumerated every org's id
 * to make it easy.
 *
 * It survived T-138 and a daily review because the capabilities exist and LOOK enforced:
 * `view_trial_balance` and `view_financial_reports` are both in `CAPABILITY_MATRIX`, and
 * `tests/unit/no-client-supplied-actor.test.ts` passes — but that guard scans for a client-supplied
 * ACTOR, and these pages were reading a client-supplied ORG.
 *
 * ⭐ **The structural lesson.** Every MUTATION in this repo is gated because `authorize()` sits
 * inside the domain services a mutation must call. A READ has no such choke point — page →
 * `getDb()` → SQL touches no layer that has ever heard of an actor. That is why this file exists:
 * to be the choke point reads did not have. **A new read surface goes through `reportScope()`.**
 *
 * ## The model (Ian, 2026-08-26)
 *
 * > *"signed in user = own org; for multi-store org up one step to store access / storeId linked
 * > to profile"*
 *
 * The org comes from the session and is never accepted from the URL. Which STORES a person may
 * see comes from `person_store_scope` — the axis that already existed and that `authorize()`
 * already enforces for every store-scoped capability. Someone scoped to Lipa sees Lipa; someone
 * scoped to every store in the org sees the org-wide view.
 */
import { accessRepo, type Tx } from '@shareat/db';
import { authorize, can, type Actor, type Capability } from '@shareat/auth';
import { asc, eq } from 'drizzle-orm';
import { schema } from '@shareat/db';
import { createElement, type ReactNode } from 'react';
import { cookies } from 'next/headers';
import { ALL_STORES, rememberedStoreChoice, topBarStoreIdFromJar } from '../../lib/active-store';
import { requirePageAccess, StoreNotOpenableHere } from '../../lib/page-access';
import { withOrgPrincipal } from '../expenses/lib';

export { withOrgPrincipal } from '../expenses/lib';

export interface StoreOption {
  id: string;
  name: string;
  code: string;
}

export interface ReportScope {
  actor: Actor;
  orgName: string;
  orgCode: string;
  /** ONLY the stores this person may see. Never every store in the org unless they are scoped
   *  to every store in the org. */
  stores: StoreOption[];
  /** The store the report is limited to, or `undefined` for an org-wide view — which is only
   *  ever reachable by someone scoped to the whole org. */
  storeId: string | undefined;
  coversWholeOrg: boolean;
}

/** What `reportScope` hands back when the route's capability is missing: the card a page returns as it is. */
export interface ReportRefusal {
  refusal: ReactNode;
}

/**
 * Resolves who is asking, what they may see, and refuses if they may not. A caller early-returns the result when
 * `'refusal' in scope` (a page returns `scope.refusal`; a CSV route answers 403).
 *
 * `capability` is the one this report needs — `view_trial_balance` (org-scoped) or
 * `view_financial_reports` (store-scoped).
 *
 * ⚠️ For a store-scoped capability the check runs **once per store being reported on**, not once
 * for the request. The org-wide view reports on every store the person holds, so it authorizes
 * every one of them — which is the honest reading of "you may see these stores' money", and it
 * means a person scoped to two of five stores cannot reach an org-wide total by omitting the
 * filter.
 */
export async function reportScope(
  path: string,
  capability: Capability,
  requestedStoreId: string | undefined,
  opts: { followTopBar?: boolean } = {},
): Promise<ReportScope | ReportRefusal> {
  // DEF-867: the page-level gate FIRST, so a person without the route's capability gets the standard refusal card, not the error
  // boundary. `authorizeForScope` below stays the data gate (defence in depth) and still throws for a route the map leaves open.
  const { actor, refusal } = await requirePageAccess(path);
  if (refusal) return { refusal };

  return withOrgPrincipal(actor.orgId, async (tx) => {
    const [org] = await tx
      .select({ name: schema.organizations.name, code: schema.organizations.code })
      .from(schema.organizations)
      .where(eq(schema.organizations.id, actor.orgId))
      .limit(1);

    const { stores, coversWholeOrg } = await scopedStores(tx, actor);

    // A requested store is honoured only if it is one of theirs. Anything else falls back — and
    // for someone who is NOT org-wide the fallback is their first store, never "all stores",
    // because "all" for them would silently widen the report past their scope.
    // T-764: `all` (`?store=all`) is the top bar's "All stores" and means no store for a viewer who covers the whole org; a viewer who does not gets the last single
    // store the top bar remembers when they still hold it, else their FIRST store (never a total). With no `?store=` at all, a page that follows the top bar
    // (`followTopBar`: the dashboard and the report pages, not the exports or the fixed-scope pages) takes the remembered choice. `all:<id>` is parsed by `storeChoice`, so the id behind
    // it is checked against `stores` like any other; a plain `?store=` (even an empty one from a filter form) is never overridden by the cookie.
    const jar = opts.followTopBar ? await cookies() : undefined;
    const remembered = jar ? rememberedStoreChoice(jar, stores) : undefined;
    // T-771 S3: a viewer who is not org-wide has the top bar offering exactly `stores`, so the store it shows is the one a page that follows it takes (never another).
    // Where a page does not follow the top bar (an export, a fixed-scope page) the first store they hold is still the default.
    const [firstHeld] = stores;
    const topBar = jar ? topBarStoreIdFromJar(jar, stores.map((s) => ({ id: s.id, isActive: true }))) : firstHeld?.id;
    const useMemory = remembered !== undefined && requestedStoreId === undefined;
    const askedAll = requestedStoreId === ALL_STORES || (useMemory && remembered.all);
    const named = requestedStoreId && stores.some((s) => s.id === requestedStoreId) ? requestedStoreId : undefined;
    let storeId: string | undefined;
    if (named) storeId = named;
    else if (askedAll) storeId = coversWholeOrg ? undefined : (remembered?.storeId ?? topBar);
    else if (useMemory && remembered.storeId) storeId = remembered.storeId;
    else storeId = coversWholeOrg ? undefined : topBar;

    // T-771 S3: a page that follows the top bar, on a store where this viewer's words are blocked, says so in one sentence naming that store; it never shows another store's figures
    // and never throws a denial at a person who only picked a store in the top bar. (A store named in the URL keeps the data gate's error: that is a forged or stale link.)
    if (opts.followTopBar && storeId && !named && (await storeBlocked(tx, actor, capability, storeId))) {
      const name = stores.find((s) => s.id === storeId)?.name;
      if (name) return { refusal: createElement(StoreNotOpenableHere, { storeName: name, canPickAnother: stores.length >= 2 }) };
    }

    await authorizeForScope(tx, actor, capability, storeId, stores);

    return {
      actor,
      orgName: org?.name ?? 'Unknown organisation',
      orgCode: org?.code ?? '—',
      stores,
      storeId,
      coversWholeOrg,
    };
  });
}

/**
 * T-435 — the store list half of `reportScope`, extracted so every personal-data page uses the SAME rule (bible row 353).
 *
 * Active stores only (DEF-200: `personCoversWholeOrg` answers from ACTIVE stores, so a list that also held retired ones made
 * `authorize` hit a store nobody has a row for). The whole org's active stores if the actor covers the whole org, else the
 * actor's own scope rows. `includeRetired` (payroll final pay at a closed branch) adds retired stores ONLY where the actor
 * has a scope row, so `authorize` can pass; no admin bypass.
 */
export async function scopedStores(
  tx: Tx,
  actor: Actor,
  opts: { includeRetired?: boolean } = {},
): Promise<{ stores: StoreOption[]; coversWholeOrg: boolean }> {
  const orgStores = await tx
    .select({
      id: schema.stores.id,
      name: schema.stores.name,
      code: schema.stores.code,
      isActive: schema.stores.isActive,
    })
    .from(schema.stores)
    .where(eq(schema.stores.orgId, actor.orgId))
    .orderBy(asc(schema.stores.name));

  const coversWholeOrg = await accessRepo.personCoversWholeOrg(tx, actor.personId, actor.orgId);
  const heldIds = new Set(await accessRepo.storeIdsForPerson(tx, actor.personId));
  const stores = orgStores
    .filter((s) => (s.isActive ? coversWholeOrg || heldIds.has(s.id) : opts.includeRetired === true && heldIds.has(s.id)))
    .map(({ id, name, code }) => ({ id, name, code }));
  return { stores, coversWholeOrg };
}

/** True when `capability` is store-scoped and `actor` does not hold it at `storeId`. */
async function storeBlocked(tx: Tx, actor: Actor, capability: Capability, storeId: string): Promise<boolean> {
  const { CAPABILITY_SCOPE } = await import('@shareat/auth');
  if (CAPABILITY_SCOPE[capability] !== 'store') return false;
  return !(await can(tx, actor, capability, { storeId }));
}

async function authorizeForScope(
  tx: Tx,
  actor: Actor,
  capability: Capability,
  storeId: string | undefined,
  stores: StoreOption[],
): Promise<void> {
  const { CAPABILITY_SCOPE } = await import('@shareat/auth');

  if (CAPABILITY_SCOPE[capability] !== 'store') {
    await authorize(tx, actor, capability, {});
    return;
  }

  if (storeId) {
    await authorize(tx, actor, capability, { storeId });
    return;
  }

  // Org-wide view of a store-scoped capability: prove it for every store it will include.
  if (stores.length === 0) {
    await authorize(tx, actor, capability, {});
    return;
  }
  for (const s of stores) {
    await authorize(tx, actor, capability, { storeId: s.id });
  }
}

/** Runs a report query under the RLS principal, so the database is a real backstop rather than a
 *  setting nobody exercised. The reports were the ONE place in this app still reading off the
 *  unrestricted owner connection. */
export async function runReport<T>(orgId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return withOrgPrincipal(orgId, fn);
}


/**
 * T-435 / bible row 353 - customer names and balances in a report only for stores where the viewer holds
 * `record_ar_collection` (view_financial_reports alone is not a right to read customers). One store: that store. Org-wide view:
 * every store in the list must pass.
 */
export async function mayReadCustomerBalances(scope: Pick<ReportScope, 'actor' | 'stores' | 'storeId'>): Promise<boolean> {
  return withOrgPrincipal(scope.actor.orgId, async (tx) => {
    const ids = scope.storeId ? [scope.storeId] : scope.stores.map((s) => s.id);
    if (ids.length === 0) return false;
    for (const storeId of ids) {
      if (!(await can(tx, scope.actor, 'record_ar_collection', { storeId }))) return false;
    }
    return true;
  });
}
