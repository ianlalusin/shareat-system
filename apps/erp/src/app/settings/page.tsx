import { Children, cloneElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { heldCapabilities, type Capability } from '@shareat/auth';
import { withOrgPrincipal } from '../expenses/lib';
import { requirePageAccess } from '../../lib/page-access';
import { navHrefAllowed } from '../../lib/route-capability';
import { Page } from '@/components/shell/Page';
import { FindSetting } from './FindSetting';

export const metadata = { title: 'Settings — Shareat System' };
// Reads the session cookie, so it can never be statically rendered — declared rather than left to
// be inferred, matching `/settings/attendance`.
export const dynamic = 'force-dynamic';

/**
 * `/settings` — the one door to every business setting. T-229 slice 1, regrouped by T-587 S1.
 *
 * ⭐ **Four sections, one bordered panel each, ROWS not cards** (T-587, Ian 15 Nov 2026). A row is a label, one
 * line saying what changes there, an optional "Also called" for a renamed screen, and a chevron; the whole row is
 * the link. A hub is navigation, so it is not a grid of cards (cards are records with actions, T-582/T-583).
 * The sentence stays one line on purpose: v1's hub (`ERP-rebuild/src/app/manager/settings/page.tsx:21-88`) is right
 * that a specific sentence beats a category word, and wrong that it must be a paragraph.
 *
 * ⭐ **Role-aware: a row the signed-in person may not open is not rendered, and a section with no rows is not
 * rendered** (hide, not tease). The test is `navHrefAllowed` over `ROUTE_CAPABILITY` — the very map the sidebar
 * filters by (`AppShell`) and `requirePageAccess` refuses by — so the hub, the sidebar and the page gate cannot
 * drift (T-288; DEF-310's shape). ⛔ Hiding is presentation, never the control: each screen still gates its own
 * read, and every write still runs `authorize()`. A route with NO key in that map (`/expenses/recurring`) shows to everyone who reaches the hub.
 *
 * ⭐ **"View only" (T-587 S2).** A row the person can open but not change wears a small "View only" word pill. Each row
 * declares `writeCap`: the capability (or list, ANY one enough) its save action really authorizes, read from the action and
 * not assumed. It is the one new datum, and `tests/t587-s2-view-only.test.ts` reads each screen's source to prove the word is
 * still the one authorized there. Where a route's read key IS its write key the pill can never show (a person without it never
 * sees the row), which is correct, not a gap.
 *
 * ⭐ **The hub lists only settings with no other home (Ian, 16 Dec 2026: "so it does not look so crowded").** A setting that is
 * itself a sidebar entry, or one tab or link away from a sidebar entry's own page, is NOT a row here: Menu hours and Kitchen stations
 * (Menu tabs), Spending limits (Budgets), Recurring bills, Store positions (Staff), Failed clock punches (Attendance). They are named
 * once in the one-line "Elsewhere" band at the foot, so Find a setting and a manager looking here still reach them. /admin/stores was
 * listed twice and is one row now. Clock terminals and Payroll rates stay: no sidebar page links to them.
 *
 * ⛔ **Every `href` below is a LITERAL at the call site, and it must stay that way.** The obvious shape for a hub —
 * one array mapped to `<a href={row.href}>` — is **invisible to `tests/unit/nav-route-reachability.test.ts`**, whose
 * `LINK` regex deliberately trusts only a literal (`href=` + a quote + a path): `requireActor('/staff/hire')` and
 * `revalidatePath('/expenses')` both name paths and neither puts a control on a screen, so the guard refuses to
 * infer. Mapping an array made this hub's own children read as orphans and failed the build, correctly by the
 * guard's contract though the runtime links were real. So do not "tidy" these into a data table. `Section` reads
 * each row's `href` prop to decide whether to show it, which keeps the literal in the markup AND the filter.
 */
export default async function SettingsPage() {
  const { actor, refusal } = await requirePageAccess('/settings');
  // ⭐ T-288 — the READ gate. Ian, 2026-09-12: "do both hide the menu and gate the reads."
  if (refusal) return refusal;
  // ⛔ Principalled, like `AppShell`: `heldCapabilities` reads org-scoped rows (T-231).
  const held = await withOrgPrincipal(actor.orgId, (tx) => heldCapabilities(tx, actor));

  return (
    <Page
      density="table"
      title="Settings"
      description={
        <>
          Everything you set up for your stores, your company and your team. Changes apply to what is
          recorded from now on; past records stay as they are.
        </>
      }
    >

      {/* T-587 S3: filters the rows below by their visible text (`data-settings-*` hooks); the rows themselves stay server-rendered literals. */}
      <FindSetting />

      {/* ⚠️ One column first and no `min-w` anywhere: DEF-199 measured 24 of 66 routes scrolling sideways at 390px.
          Phone portrait is the canvas; two columns only from `lg`, flowed as CSS columns (not a row grid) so a short
          panel never leaves a hole beside a tall one. */}
      <div className="lg:columns-2 lg:gap-4">
        <Section title="This store" held={held}>
          <SettingsRow
            href="/settings/sales-channels"
            title="Sales channels (walk-in, Grab, Foodpanda)"
            hint="Whether a channel’s money arrives that day or waits for the platform to pay."
            writeCap="manage_store_settings"
          />
          <SettingsRow href="/settings/customer-app" title="Customer app" also="Diner app, Lobby, Banners, Table codes" hint="Switch the diner phone app on for a store, set its lobby check-in, promo banners and end a table code." writeCap="manage_customer_app" />
          <SettingsRow href="/settings/online-ordering" title="Online ordering" also="Website shop, Delivery, Pickup" hint="When the website shop takes orders for a store, its delivery fee and limits, and what customers see." writeCap="manage_online_ordering" />
          <SettingsRow href="/settings/wastage-monitor" title="Wastage Monitor" hint="Who answers for a wasted or refunded order at each store." writeCap="manage_store_settings" />
          <SettingsRow href="/settings/checklists" title="Checklists" hint="The duties each shift ticks off every day, and which need a photo." writeCap="manage_checklists" />
          <SettingsRow href="/settings/waiting-goods" title="Waiting goods" hint="How long goods may wait in Receiving before the manager is told." writeCap="manage_store_settings" />
          <SettingsRow href="/settings/face-clock" title="Face clock-in" also="Camera clock-in, Face trial" hint="Switch a store between the scanner and the camera, and read how the camera trial is going." writeCap="manage_store_settings" />
          <SettingsRow href="/settings/attendance" title="Attendance & payroll" hint="Shift hours, late policy, overtime, holiday pay and the pay period." writeCap="manage_store_settings" />
        </Section>

        <Section title="Company" held={held}>
          <SettingsRow href="/settings/organization" title="Organisation" hint="The registered name, TIN and tax type the books are kept under." writeCap="manage_chart_of_accounts" />
          <SettingsRow href="/settings/expense-categories" title="Expense categories" hint="Which account each kind of spend debits." writeCap="manage_chart_of_accounts" />
          <SettingsRow href="/settings/business-rules" title="Business rules" hint="Payout tolerance, loan rounding, and the withholding and VAT rates." writeCap="manage_business_rules" />
          <SettingsRow href="/settings/reasons" title="Reason lists" hint="The reasons the POS offers for a cancel, a void, an unlock, a birthday decline or a claim reject." writeCap="manage_business_rules" />
          <SettingsRow href="/settings/social" title="Inbox pages" hint="The Facebook pages the Messenger inbox answers for, and the store each one belongs to." writeCap="manage_social_channels" />
          <SettingsRow href="/settings/ai-hub" title="AI hub" hint="AI provider keys, which models answer, the spending cap and the AI switches." writeCap="manage_ai_hub" />
          <SettingsRow href="/payroll/rates" title="Payroll rates" hint="SSS, PhilHealth, Pag-IBIG and tax tables, and minimum wages." writeCap="manage_payroll_rates" />
          <SettingsRow href="/settings/usage-tolerance" title="Usage tolerance" hint="How far recorded stock usage may stray from what POS sales imply." writeCap="set_menu_depletion" />
          <SettingsRow href="/admin/stores" title="Stores" also="Table names, Discounts, Charges" hint="Open or close a store, name its tables, and set its discounts, charges and stock model." writeCap="manage_stores" />
        </Section>

        <Section title="People and access" held={held}>
          <SettingsRow href="/admin/users" title="Users and roles" hint="Who can sign in, their role, their stores and their extra rights." writeCap="manage_users" />
          <SettingsRow href="/admin/access-defaults" title="Position access defaults" hint="What each position can do, store by store." writeCap="grant_capability" />
          <SettingsRow href="/settings/pages" title="Staff pages" hint="Turn specific pages on or off for non-admin staff (for example, Leave)." also="Page switches, Hide pages" writeCap="manage_business_rules" />
        </Section>

        <Section title="Devices and connections" held={held}>
          <SettingsRow
            href="/settings/tablets"
            title="Tablets"
            hint="Each store’s tablets and who can sign in on them: Employee IDs, PINs, printer paper, the POS switch, and removing a lost tablet. Link a tablet with Add tablet: show the code here and scan it with the tablet."
            writeCap="pair_pos_tablet"
          />
          <SettingsRow href="/attendance/terminals" title="Clock terminals" hint="Register a clock terminal and enrol cards or fingerprints." writeCap="provision_clock_terminal" />
          <SettingsRow href="/settings/pos-link" title="Old POS (v1) link" also="POS link, v1 link" hint="For stores still on the old POS (version 1): which POS store each one sells under." writeCap="manage_chart_of_accounts" />
        </Section>
      </div>

      <Elsewhere held={held}>
        <MovedLink href="/menu?tab=hours" label="Menu hours" where="Menu" />
        <MovedLink href="/menu?tab=kitchen" label="Kitchen stations" where="Menu" />
        <MovedLink href="/budgets" label="Spending limits" where="Budgets" />
        <MovedLink href="/expenses/recurring" label="Recurring bills" where="Money" />
        <MovedLink href="/staff?view=positions" label="Store positions" where="Staff" />
        <MovedLink href="/attendance/lane" label="Failed clock punches" where="Attendance" />
      </Elsewhere>

      {/* ⭐ Named rather than silently absent — the pattern `/expenses/recurring` set when its job was blocked. The reason it is not a form yet:
          four different things put a staff member into debt and none of them checks a limit, so a box here would look like a control without being
          one. UI UX (T-587): that reasoning is for developers, so managers read one plain line. */}
      <p data-settings-footnote className="text-sm text-neutral-600 dark:text-neutral-400">Staff advance limits: not set up yet.</p>
    </Page>
  );
}

/** One bordered panel. Renders only the rows the person may open; renders nothing when none remain. */
function Section({ title, held, children }: { title: string; held: ReadonlySet<string>; children: ReactNode }) {
  const rows = Children.toArray(children).filter(
    (c): c is ReactElement<RowProps> => isValidElement<RowProps>(c) && navHrefAllowed(c.props.href.split('?')[0]!, held),
  );
  if (rows.length === 0) return null;
  return (
    <section data-settings-section className="mb-2 break-inside-avoid overflow-hidden rounded-lg border border-neutral-200 dark:border-neutral-800">
      <h2 className="border-b border-neutral-200 px-4 py-2 text-base font-semibold dark:border-neutral-800">{title}</h2>
      <ul className="divide-y divide-neutral-200 dark:divide-neutral-800">
        {rows.map((r) => (
          <li data-settings-row key={r.props.href}>{cloneElement(r, { viewOnly: viewOnly(r.props.writeCap, held) })}</li>
        ))}
      </ul>
    </section>
  );
}

type RowProps = { href: string; title: string; hint: string; also?: string; writeCap: Capability | readonly Capability[]; viewOnly?: boolean };

/** Read but not change: the person holds none of the capabilities the screen's save action authorizes. A list means ANY one is enough. */
function viewOnly(writeCap: RowProps['writeCap'], held: ReadonlySet<string>): boolean {
  return ![writeCap].flat().some((c) => held.has(c));
}

/**
 * One row: the whole row is the link. ⚠️ `href` is a variable HERE by necessity — the guard reads the **call
 * sites** above, which are literal, and that is the honest arrangement: the literal a reader sees in the markup
 * is the href that actually renders.
 */
function SettingsRow({ href, title, hint, also, viewOnly }: RowProps) {
  return (
    <a
      href={href}
      className="flex min-h-11 items-center gap-2 px-4 py-2 transition-colors hover:bg-neutral-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ink dark:hover:bg-neutral-900"
    >
      <span className="min-w-0 flex-1">
        <span className="block font-medium">
          {title}
          {viewOnly && (
            <span className="ml-2 inline-block rounded-full border border-neutral-300 px-2 py-0.5 align-middle text-xs font-normal text-neutral-700 dark:border-neutral-600 dark:text-neutral-300">View only</span>
          )}
        </span>{' '}
        {/* the spaces keep title, hint and "Also called" apart when the row's text is read for Find a setting */}
        <span className="block text-sm text-neutral-600 dark:text-neutral-400">{hint}</span>{' '}
        {also && <span className="block text-xs text-neutral-600 dark:text-neutral-400">{`Also called: ${also}`}</span>}
      </span>
    </a>
  );
}

type MovedProps = { href: string; label: string; where: string };

/** One compact band of plain links to settings that live on another screen. Shown only to a person who may open the route (hide, not tease). Each link is its own `data-settings-row`, so Find a setting still finds a moved one. */
function Elsewhere({ held, children }: { held: ReadonlySet<string>; children: ReactNode }) {
  const links = Children.toArray(children).filter(
    (c): c is ReactElement<MovedProps> => isValidElement<MovedProps>(c) && navHrefAllowed(c.props.href.split('?')[0]!, held),
  );
  if (links.length === 0) return null;
  return (
    <section data-settings-section className="mb-2">
      <div className="flex flex-wrap items-center gap-x-4 text-sm">
        <h2 className="font-semibold">Elsewhere</h2>
        <ul className="flex flex-wrap gap-x-4">
          {links.map((l) => (
            <li data-settings-row key={l.props.href}>{l}</li>
          ))}
        </ul>
      </div>
    </section>
  );
}

/** ⚠️ `href` is a variable here by necessity; the literal sits at the call site above, where the reachability guard reads it. */
function MovedLink({ href, label, where }: MovedProps) {
  return (
    <>
      <a href={href} className="inline-flex min-h-11 items-center underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ink">{label}</a>{' '}
      <span className="text-neutral-600 dark:text-neutral-400">in {where}</span>
    </>
  );
}
