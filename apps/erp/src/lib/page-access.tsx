/**
 * T-288 — the page-level READ gate. Ian, 2026-09-12: *"do both hide the menu and gate the reads."*
 *
 * ## ⛔ What changed, and what deliberately did not
 *
 * Until now every admin screen's `lib.ts` carried the same note: *"plain reads go straight through
 * with no capability gate — the gate belongs to the WRITE."* That was DEF-051's remedy, and its
 * reasoning — *presentation is not a control* — remains true and is not repealed. What was missing
 * is the control that hiding was supposed to sit on top of. This is that control.
 *
 * ⛔ **Every existing write gate is untouched.** `authorize()` still runs inside every domain
 * service. This is a SECOND layer for reads (bible §15.11: no layer may be the only one for a
 * given risk), not a replacement for the first.
 *
 * ## ⚠️ Why it returns a refusal instead of redirecting
 *
 * A redirect to `/` from a screen the person reached deliberately is indistinguishable from a bug,
 * and it teaches nobody anything. The card names the capability, so a manager who needs it can ask
 * for it by name — which is exactly what `/admin/users`' grant screen takes.
 */
// ⛔ From the CHOKEPOINT, not from `@shareat/db` — T-261 §B6. That module is where the
//    constraint-refusal counter lives; a direct import silently bypasses it.
import { withOrgPrincipal } from '../app/expenses/lib';
import { CAPABILITY_LABEL, heldCapabilities, type Actor, type Capability } from '@shareat/auth';
import { requestMemo } from './request-memo';
import { markOutcome } from '@shareat/core/speed';
import { requireSession } from './session';
import { capabilitiesForRoute } from './route-capability';
import { routeHasNoRule } from './route-open-lists';
import { isOrgWideRole } from './can-read-at-store';
import { canSeeStaffRoute } from './staff-page-visibility';

/**
 * T-602 S3: the person's held capability set, read ONCE per request (React `cache`, keyed on the two primitive ids, never an object).
 * Page-level READ gate and nav filter only; `authorize()` / `can()` in domain services and actions are never memoised.
 */
export const heldFor = requestMemo((orgId: string, personId: string) => withOrgPrincipal(orgId, (tx) => heldCapabilities(tx, { orgId, personId })));

export interface PageAccess {
  actor: Actor;
  /** Non-null when the actor may NOT read this route — render it and return immediately. */
  refusal: React.ReactNode | null;
}

/**
 * Establishes the session, then decides whether this actor may READ `route`.
 *
 * ⚠️ `route` is the page's own literal path, passed by the page, because a Server Component cannot
 * read its own pathname in Next 16 (`AppShell.tsx` carries the same note and the doc reference).
 * `tests/unit/route-capability-coverage.test.ts` is what stops a page passing the wrong one or
 * forgetting the call entirely.
 */
export async function requirePageAccess(route: string): Promise<PageAccess> {
  const { actor } = await requireSession(route);
  // T-616: deny by default. A route with no map entry, not approved-open and not awaiting Ian's decision, is refused (CI also fails it).
  if (routeHasNoRule(route)) {
    markOutcome('refused');
    const isAdmin = await withOrgPrincipal(actor.orgId, (tx) => isOrgWideRole(tx, actor));
    return { actor, refusal: <NoRuleRefused isAdmin={isAdmin} /> };
  }
  // Admin-controlled page switches (Settings > Staff pages, Managers + Staff): hidden for the role across nav, tiles, actions AND direct URLs.
  if (!(await canSeeStaffRoute(actor, route))) {
    markOutcome('refused');
    return { actor, refusal: <PageTurnedOffRefused /> };
  }
  const accepted = capabilitiesForRoute(route);
  if (accepted.length === 0) return { actor, refusal: null };

  // ⛔ `withOrgPrincipal`, never a bare `transaction()` — T-231. A plain transaction connects as
  //    the table OWNER, for which row-level security does not apply, so every policy in the
  //    database is switched off for the query. This one reads `person_roles` and `person_grants`,
  //    which are org-scoped: unprincipalled, a read gate would have been consulting rows across
  //    tenancy boundaries. Caught by `tests/unit/no-direct-transaction-in-erp.test.ts`.
  const held = await heldFor(actor.orgId, actor.personId);
  if (accepted.some((c) => held.has(c))) return { actor, refusal: null };

  markOutcome('refused');
  return { actor, refusal: <AccessRefused accepted={accepted} /> };
}

/** True when `actor` holds ANY of `capabilities` (org-wide union, the same read the route gate makes). For a page that must degrade, not refuse. */
export async function holdsAny(actor: Actor, capabilities: readonly Capability[]): Promise<boolean> {
  const held = await heldFor(actor.orgId, actor.personId);
  return capabilities.some((c) => held.has(c));
}

/** "a", "a or b", "a, b or c" - the plain-words list of what opens a screen. */
function orList(items: readonly string[]): string {
  return items.length < 2 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} or ${items[items.length - 1]}`;
}

function PageTurnedOffRefused() {
  return (
    <div className="mx-auto max-w-xl p-8" data-page-turned-off="true">
      <div className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200">
        <h1 className="text-base font-semibold">Page turned off</h1>
        <p className="mt-2">This page is currently turned off for your role. Ask an admin if you need access.</p>
        <a
          href="/"
          className="mt-4 inline-flex min-h-[44px] items-center rounded border border-amber-400 px-4 py-2 font-medium hover:bg-amber-100 dark:border-amber-700 dark:hover:bg-amber-900"
        >
          Back to the dashboard
        </a>
      </div>
    </div>
  );
}

/** T-616: the existing no-access card, plus a line for admins (who can fix it) saying why. */
function NoRuleRefused({ isAdmin }: { isAdmin: boolean }) {
  return (
    <div className="mx-auto max-w-xl p-8" data-no-rule="true">
      <div className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200">
        <h1 className="text-base font-semibold">You do not have access to this screen</h1>
        <p className="mt-2">Ask an administrator to give you access under Users and roles.</p>
        {isAdmin && <p className="mt-2 font-medium">This page has no access rule yet.</p>}
        <a
          href="/"
          className="mt-4 inline-flex min-h-[44px] items-center rounded border border-amber-400 px-4 py-2 font-medium hover:bg-amber-100 dark:border-amber-700 dark:hover:bg-amber-900"
        >
          Back to the dashboard
        </a>
      </div>
    </div>
  );
}

function AccessRefused({ accepted }: { accepted: readonly Capability[] }) {
  // T-589 B3a: plain words, never the raw key (kept in `data-capability` for tests and support only).
  return (
    <div className="mx-auto max-w-xl p-8" data-capability={accepted.join(' ')}>
      <div className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200">
        <h1 className="text-base font-semibold">You do not have access to this screen</h1>
        <p className="mt-2">
          This screen is for people who can {orList(accepted.map((c) => CAPABILITY_LABEL[c]))}. Ask an administrator to give you access under Users and roles.
        </p>
        <p className="mt-2 text-xs">
          Your sign-in is fine. This is about what the account is allowed to see, not who you are.
        </p>
        {/* ⚠️ A real control, sized to the 24px touch floor — NOT a bare inline <a>, which
            `action-link-sweep` correctly measured at 20px inside this text. The same call as the
            one deleted from the store page earlier today: fix the control, never baseline it. */}
        <a
          href="/"
          className="mt-4 inline-flex min-h-[44px] items-center rounded border border-amber-400 px-4 py-2 font-medium hover:bg-amber-100 dark:border-amber-700 dark:hover:bg-amber-900"
        >
          Back to the dashboard
        </a>
      </div>
    </div>
  );
}

/**
 * T-435 — the one sentence for a requested store the actor does not hold (design 3). Nothing else: no store name, no
 * fallback to another store.
 */
export function StoreNotAvailable() {
  return (
    <div className="mx-auto max-w-xl p-8">
      <div className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200">
        <p>This store is not available to you.</p>
      </div>
    </div>
  );
}

/**
 * T-771 S1 - the top bar is on a store where the viewer does not hold this page's words. One honest sentence naming that store, never a quiet
 * switch to another one. The "pick another" line shows only when the top bar has another store to offer.
 */
export function StoreNotOpenableHere({ storeName, canPickAnother }: { storeName: string; canPickAnother: boolean }) {
  return (
    <div className="mx-auto max-w-xl p-8">
      <div className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200">
        <p>{`You can't open this page at ${storeName}.`}</p>
        {canPickAnother ? <p className="mt-2">Pick another store in the top bar.</p> : null}
      </div>
    </div>
  );
}

/** T-771 S3 - a report that is for ONE store, opened while the top bar says "All stores": one plain sentence, never a quiet pick of some store. */
export function PickOneStore() {
  return (
    <div className="mx-auto max-w-xl p-8">
      <div className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200">
        <p>Pick one store in the top bar to see this report.</p>
      </div>
    </div>
  );
}
