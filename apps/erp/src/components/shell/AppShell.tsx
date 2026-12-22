/**
 * T-234 slice 1 — the shell root: reads the session and the sidebar cookie, renders `TopBar` +
 * `Sidebar` + the single `<main>` this app owns (lane B's `Page`, slice 2, renders a plain `<div>`
 * inside it — not its own `<main>`, or the document gets two landmarks). Returns bare `{children}`
 * whenever there is no session, exactly as `Nav()` did before this task — and now also whenever
 * `../../proxy` has tagged the request as the kiosk (DEF-233 / T-246).
 *
 * ⭐ **DEF-233, fixed by T-246.** `/clock`'s Firebase auth is entirely separate from this app's own
 * `__session` cookie (`apps/erp/src/lib/session.ts`), so the session check alone let the ERP's
 * chrome render on `/clock` whenever a manager held an ERP session in the same browser. A Server
 * Component cannot read the current pathname in Next 16
 * (`node_modules/next/dist/docs/01-app/03-api-reference/04-functions/use-pathname.md`), so
 * `../../proxy` (matcher-scoped to `/clock`) tags the request with `KIOSK_HEADER` on the way in;
 * this reads it via `headers()`. ⛔ Presentation only — it decides chrome, never access.
 */
import { cookies, headers } from 'next/headers';
import { Suspense } from 'react';
// ⛔ From the CHOKEPOINT, not from `@shareat/db` — T-261 §B6. That module is where the
//    constraint-refusal counter lives; a direct import silently bypasses it.
import { withOrgPrincipal } from '../../app/expenses/lib';
import { heldFor } from '../../lib/page-access';
import { hiddenRoutesForViewer } from '../../lib/staff-page-visibility';
import { staffRouteVisible } from '@shareat/domain';
import { accessRepo, commissaryCatalogueRepo, personsRepo } from '@shareat/db';
import { currentSession } from '../../lib/session';
import { showBackToPos } from '../../lib/back-to-pos-server';
import { GROUPS } from '../nav';
import { commissaryNavAllowed, navHrefAllowed } from '../../lib/route-capability';
import { KIOSK_HEADER } from './kiosk';
import { SIDEBAR_COOKIE_NAME, parseSidebarState } from './sidebar-state';
import { rememberedStoreChoice, topBarStoreIdFromJar } from '../../lib/active-store';
import { headerStoresFor } from '../../lib/header-stores';
import { FREEZE_HEADER_COOKIE, parseFreezeHeader } from './freeze-header';
import { THEME_COOKIE_NAME, parseTheme } from './theme-state';
import { ShareatIconDefs } from '../ui/ShareatIcon';
import { Sidebar, SidebarProvider } from './Sidebar';
import { TopBar } from './TopBar';
// T-630: the breadcrumb on every page, mounted here once so no page can opt out by forgetting it.
import { Breadcrumbs } from './Breadcrumbs';
import { PhoneTableCards } from './PhoneTableCards';
import { ScreenState } from './ScreenState';
// T-641: the Ask ERP button and side panel, for a person who holds `use_ask_erp`.
import { AskErpLauncher } from '../ask-erp/AskErpLauncher';
import { ASK_ERP_CLEARANCE } from '../ask-erp/dock';

export async function AppShell({ children }: { children: React.ReactNode }) {
  const session = await currentSession();
  const headerList = await headers();
  if (!session || headerList.has(KIOSK_HEADER)) return <>{children}</>;

  const cookieStore = await cookies();
  const initialState = parseSidebarState(cookieStore.get(SIDEBAR_COOKIE_NAME)?.value);
  const freezeHeader = parseFreezeHeader(cookieStore.get(FREEZE_HEADER_COOKIE)?.value);
  const theme = parseTheme(cookieStore.get(THEME_COOKIE_NAME)?.value);

  /**
   * ⭐ **T-288 — Ian, 2026-09-12: *"do both hide the menu and gate the reads."***
   *
   * Until now this sidebar did no filtering of any kind: a cashier signing in with a store PIN on
   * a counter tablet was shown Users, Stores, Payroll and the whole ledger. Nothing could be
   * CHANGED — every write is gated in the domain — but everything could be read.
   *
   * ⛔ **Hiding is not the control and never becomes one.** The same `ROUTE_CAPABILITY` map drives
   * `requirePageAccess`, which refuses the route itself, so typing the URL gets a refusal card
   * rather than the data. One declaration, two consumers — because a nav filter and a page gate
   * reading separate lists drift silently in the dangerous direction (DEF-310's shape).
   *
   * ⚠️ Two queries per authenticated request, not one per link: `heldCapabilities` reads the role
   * and the grant rows once.
   */
  // ⛔ Principalled — see `page-access.tsx`'s note. T-231.
  // DEF-803: the commissary usage rides the same transaction - one more cheap query, not one per link.
  const [held, hiddenRoutes, { usage, signedInAs, backToPos, headerStores, orgWide }] = await Promise.all([
    heldFor(session.actor.orgId, session.actor.personId), // T-602 S3: shared with the page's own gate for this request
    hiddenRoutesForViewer(session.actor),
    withOrgPrincipal(session.actor.orgId, async (tx) => ({
      usage: await commissaryCatalogueRepo.commissaryUsage(tx, session.actor.orgId),
      // §6b: the stores for the header picker (presentation only; every page and the domain check scope again).
      headerStores: await headerStoresFor(tx, session.actor),
      // T-764: "All stores" on the dashboard and reports is offered only to a viewer who covers the whole organisation (the same test `reportScope` uses).
      orgWide: await accessRepo.personCoversWholeOrg(tx, session.actor.personId, session.actor.orgId),
      // DEF-271: the sign-out controls name the person, so a shared back-office PC shows who it is about to end.
      signedInAs: (await personsRepo.getPersonById(tx, session.actor.orgId, session.actor.personId))?.displayName ?? null,
      // POS-FIX: the way back to /pos from any ERP page.
      backToPos: await showBackToPos(tx, session.actor, (await heldFor(session.actor.orgId, session.actor.personId)) as ReadonlySet<string>),
    })),
  ]);
  const remembered = rememberedStoreChoice(cookieStore, headerStores);
  const headerStoreId = topBarStoreIdFromJar(cookieStore, headerStores) ?? '';
  // T-652: the Ask ERP tab floats over the page, so while it renders the workspace keeps bottom room and the last control on every page can scroll clear of it.
  const askErp = (held as ReadonlySet<string>).has('use_ask_erp');
  const allowedHrefs = GROUPS.flatMap((g) => g.links.map((l) => l.href)).filter(
    (href) => navHrefAllowed(href, held as ReadonlySet<string>) && commissaryNavAllowed(href, usage) && staffRouteVisible(href, hiddenRoutes),
  );

  return (
    <>
    <ShareatIconDefs />
    <SidebarProvider initialState={initialState}>
      {/* T-537: first in DOM = first Tab stop, so keyboard users skip the sidebar (WCAG 2.4.1). Hidden until focused; see `.erp-skip-link`. */}
      <a href="#erp-main" className="erp-skip-link">Skip to content</a>
      <div className="flex min-h-dvh">
        <Sidebar allowedHrefs={allowedHrefs} signedInAs={signedInAs} scope={`${session.actor.orgId}:${session.actor.personId}`} theme={theme} />
        <div className="flex min-w-0 flex-1 flex-col">
          <TopBar theme={theme} signedInAs={signedInAs} showAppSwitch={backToPos} freezeHeader={freezeHeader} stores={headerStores} storeId={headerStoreId} initialAll={remembered.all} chosen={remembered.all || remembered.storeId !== undefined} orgWide={orgWide} />
          <main id="erp-main" tabIndex={-1} className={`erp-workspace min-w-0 flex-1${askErp ? ` ${ASK_ERP_CLEARANCE}` : ""}`}><PhoneTableCards><Suspense fallback={null}><ScreenState scope={`${session.actor.orgId}:${session.actor.personId}`} /></Suspense><Breadcrumbs held={[...held]} />{children}</PhoneTableCards></main>
        </div>
      </div>
    </SidebarProvider>
    {/* Presentation only (like the sidebar links): the action behind it authorizes again. Not rendered for /pos, /clock or sign-in, which return bare children above. */}
    {askErp ? <AskErpLauncher /> : null}
    </>
  );
}
