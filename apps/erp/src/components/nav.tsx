import type { GroupIconKey } from './shell/icons';

/**
 * The app's navigation link data — read by `AppShell`/`SidebarNav` (T-234) to render the sidebar,
 * and by `tests/unit/nav-route-reachability.test.ts` (T-227), which text-scans this file for
 * `href: '...'` literals. **Keep every href in that exact single-quoted shape** — the guard does
 * not parse TypeScript, it greps this file's source.
 *
 * ⚠️ **Twenty-seven routes existed and not one was linked from anywhere.** `app/page.tsx` was
 * still the Phase 0 scaffold, so every screen shipped since T-122 has been reachable only by
 * typing its URL. That is invisible in a test suite and invisible in a build: both go green on a
 * page nobody can navigate to, which is the same failure shape as ERP-rebuild's Tailwind content
 * globs (a real file in an unlisted directory is indistinguishable from a passing one).
 *
 * ⭐ **T-288 — these links are now FILTERED before render.** `AppShell` computes which hrefs the
 * signed-in actor may be shown from `apps/erp/src/lib/route-capability.ts` and passes them to
 * `SidebarNav`. ⛔ This file stays pure data: it does not know about capabilities, and the filter
 * is applied by the caller. A link hidden here is ALSO refused at its own route, so the hiding is
 * never the control (DEF-051).
 *
 * ⭐ T-234 slice 1: this file used to also render the top bar (`export async function Nav()`,
 * reading the session itself). That render is gone — `AppShell.tsx` reads the session now and
 * decides whether to render a shell at all, and `SidebarNav.tsx` renders these links. This file is
 * data only, on purpose: a data module has no reason to be a Server Component, an async function,
 * or anything a test needs a running session to import.
 */
export const GROUPS: { label: string; icon: GroupIconKey; links: { href: string; label: string }[] }[] = [
  {
    label: 'Daily',
    icon: 'daily',
    links: [
      // T-211 — `/` used to be the Phase 0 scaffold; it's the dashboard now, so it earns a nav
      // entry of its own rather than relying solely on the "Shareat" logo link.
      { href: '/', label: 'Dashboard' },
      // T-654 S1: customers writing to the Facebook pages. Shown to whoever may answer for a store (`reply_social_messages`).
      { href: '/inbox', label: 'Inbox' },
      { href: '/sales-days', label: 'Sales days' },
      { href: '/sales-days/receipts', label: 'POS receipts' },
      // ⭐ DEF-137 — `recordChannelSettlement` shipped 2026-08-28 with no screen and no nav entry,
      // so the `1220` receivable every verified Foodpanda/Grab day raises had nothing that ever
      // cleared it. Beside Sales days on purpose: that screen creates the receivable, this one
      // ends it.
      // T-544: ONE entry for the whole family. Upload files, Review days and Record a settlement are tabs/pages under it (`channel-settlements/layout.tsx`);
      // the sidebar marks this entry current on every /channel-settlements/* route by prefix, and each route is still gated at its own door in ROUTE_CAPABILITY.
      { href: '/channel-settlements', label: 'Channel settlements' },
      // T-178. Beside Channel settlements on purpose: that screen clears 1220 for a channel-day
      // as a whole; this one disposes of one refunded or remade order within it.
      { href: '/wastage', label: 'Order wastage' },
      // T-779: the shift duties ticked each day, accepted or sent back by a manager.
      { href: '/checklists', label: 'Checklists' },
      { href: '/remittance', label: 'Remittance' },
      { href: '/till', label: 'Till custody' },
      // Moved here from Trade (Ian, 31 Oct): stores record new supplier invoices every day.
      // ⚠️ `/ap/invoices` has no page — only `[id]`. It pointed here as a 404 until 2026-08-30
      // (DEF-107). `/ap` lists pending invoices already; a dedicated register is T-188 §7's
      // stated omission, not an oversight.
      { href: '/ap', label: 'Supplier invoices' },
      { href: '/expenses', label: 'Expenses' },
      // T-369 S1 (DEF-198): paying staff back what they spent out of pocket. Gated by
      // `record_ap_payment` in ROUTE_CAPABILITY, so the link only shows to someone who can open it.
      { href: '/expenses/reimbursements', label: 'Reimbursements' },
      { href: '/cash-requests', label: 'Cash requests' },
      // T-678: cash handed to a colleague against their pay. Gated in ROUTE_CAPABILITY, so the link shows only to someone who can open it.
      { href: '/salary-advances', label: 'Salary advances' },
      { href: '/salary-advances/mine', label: 'My salary advances' },
    ],
  },
  {
    label: 'People',
    icon: 'people',
    links: [
      // ⭐ DEF-131 — the FK every Phase 4/5 table depends on had no live path that created one
      // until 2026-09-04. Beside Attendance on purpose: that screen needs an employmentId this
      // one is the only way to create.
      { href: '/staff', label: 'Staff' },
      { href: '/attendance', label: 'Attendance' },
      // T-436 - ask for leave, decide it, record an absence. Open to everyone: a staff member requests their own.
      { href: '/attendance/leave', label: 'Leave' },
      // T-584: certificates, memos, notices and contracts for staff. Gated by `view_documents` in ROUTE_CAPABILITY, so the link shows only to someone who can open it.
      { href: '/documents', label: 'Documents' },
      { href: '/payroll', label: 'Payroll' },
      // T-193 S5: paying SSS / PhilHealth / Pag-IBIG / BIR. Gated by `remit_statutory` in ROUTE_CAPABILITY.
      { href: '/payroll/statutory-payments', label: 'Government payments' },
    ],
  },
  {
    label: 'Inventory',
    icon: 'inventory',
    links: [
      { href: '/inventory', label: 'Stock on hand' },
      // ⭐ DEF-135 — the whole physical stock lifecycle (rooms, receiving, usage, counting) had a
      // tested engine and NO screen until 2026-09-03. Four routes, four lanes, one day.
      { href: '/inventory/locations', label: 'Rooms' },
      { href: '/inventory/deliveries', label: 'Deliveries' },
      { href: '/inventory/usage', label: 'Usage & wastage' },
      { href: '/inventory/counts', label: 'Counts' },
      // T-176, 2026-09-04 — a slicing run or prep batch posts as one stock transaction.
      { href: '/inventory/production', label: 'Production' },
      // T-650 S3: how to cook the dishes we serve but do not stock. (The recipes for things we stock are under Production.)
      { href: '/inventory/cookbook', label: 'Cookbook' },
      { href: '/inventory/low-stock', label: 'Low stock' },
      { href: '/commissary/orders', label: 'Branch orders' },
      // ⭐ DEF-129 — `commissary_item_map` had no writer anywhere until 2026-09-03, so every real
      // internal receipt threw. Links, offerings and the map live here.
      { href: '/commissary/catalogue', label: 'Commissary catalogue' },
      { href: '/commissary/discrepancies', label: 'Transit discrepancies' },
      { href: '/items', label: 'Items' },
      { href: '/items/at-store', label: 'Items at this store' },
    ],
  },
  {
    // T-669 S1 (Ian, 30 Nov 2026: "one Menu group"): everything about what a store sells in one place. Items, prices and requests are /menu (T-401 S4),
    // Tables are on each store's page (the picker is Stores). T-672 S5 (Ian): Menu hours and Kitchen stations are tabs of the one Menu page, so the group is
    // Menu (one page) · Prices · Tables · Refill rules · Requests. The old single 'Menu' entry under Inventory moved here as 'Items'.
    label: 'Menu',
    icon: 'menu',
    links: [
      { href: '/menu', label: 'Menu' },
      { href: '/prices', label: 'Prices' },
      { href: '/admin/stores', label: 'Tables' },
      { href: '/menu/refill-rules', label: 'Refill rules' },
      { href: '/menu/requests', label: 'Requests' },
      // T-729 S3: one-time promo and complaint vouchers; gated by ROUTE_CAPABILITY (manage_vouchers, owner by default).
      { href: '/vouchers', label: 'Vouchers' },
    ],
  },
  {
    label: 'Money',
    icon: 'money',
    links: [
      { href: '/money-accounts', label: 'Accounts' },
      { href: '/money-transfers', label: 'Transfers' },
      { href: '/loans', label: 'Loans' },
      { href: '/prepaid', label: 'Prepaid' },
      { href: '/fixed-assets', label: 'Fixed assets' },
      { href: '/liabilities', label: 'Liabilities' },
      // T-187 — the service-charge float's payout. Sits beside Liabilities because that is what it
      // is: 2160 is a liability to staff under RA 11360, and this is the only path that discharges
      // it. Same `view_financial_reports` gate as its neighbours.
      { href: '/service-charge', label: 'Service charge' },
      { href: '/owners', label: 'Owners' },
      // ⭐ T-215 — a cap only ever changes a decision at the moment of spending, and
      // `/expenses/new` is where that moment is. This screen is where it gets set.
      { href: '/budgets', label: 'Budgets' },
      // ⚠️ T-216 — the TEMPLATE register. Nothing acts on these yet and the screen says so in a
      // banner: the daily job is blocked on Ian deciding whether a due template drafts an expense
      // or pays itself. Linked anyway, because a screen reachable only by URL is DEF-181.
      { href: '/expenses/recurring', label: 'Recurring bills' },
    ],
  },
  {
    label: 'Trade',
    icon: 'trade',
    links: [
      { href: '/ap/suppliers', label: 'Suppliers' },
      { href: '/ap/suppliers/new', label: 'Add supplier' },
      { href: '/customers', label: 'Customers' },
      { href: '/daily-review/vendors', label: 'Added customers and suppliers' },
      // T-734: the points programme and its members; gated by ROUTE_CAPABILITY (manage_loyalty, view_loyalty_members).
      { href: '/loyalty', label: 'Loyalty' },
      { href: '/loyalty/members', label: 'Loyalty members' },
      // ⭐ DEF-138 — the entry point to the whole wholesale / inter-entity feature had no screen
      // until 2026-09-03; returns (T-179) shipped a day before the orders they return against.
      { href: '/trade/orders', label: 'Trade orders' },
      { href: '/trade/returns', label: 'Customer returns' },
    ],
  },
  {
    label: 'Franchise',
    icon: 'trade',
    links: [
      // T-398 S6d - gated by capabilitiesForRoute: sales and stock for the franchisor, the access log for the franchisee's owner.
      { href: '/franchise/sales', label: 'Franchise sales' },
      { href: '/franchise/stock', label: 'Franchise stock' },
      { href: '/franchise/access-log', label: 'Who looked at our data' },
      // T-693 / T-694: licensee companies (rate, monthly fee drafts, sales look) and the one setup screen for a franchise or a licensee. Each is gated in ROUTE_CAPABILITY.
      { href: '/licensees', label: 'Licensees' },
      { href: '/licensees/sales', label: 'Licensee sales' },
      { href: '/partners/setup', label: 'Set up a partner company' },
    ],
  },
  {
    label: 'Reports',
    icon: 'reports',
    links: [
      // ⭐ First in Reports on purpose: it answers "can this period close at all" before the
      // statements that assume it can. DEF-084 — this feed had no screen until 2026-08-30.
      { href: '/findings', label: 'Findings' },
      // T-717 S1: yesterday's flagged records, beside Findings (both are things you read, not do).
      { href: '/daily-review', label: 'Daily review' },
      // ⭐ T-245. Beside Findings on purpose, not under Setup, despite the /admin/ path: it is a
      // count you READ, the same shape as Findings, not a thing you administer. Answers "which
      // order-of-operations walls do people actually hit" — the number Ian's "count first" ruling
      // (roadmap, 8 Sep) requires before any tutorial is written.
      { href: '/admin/prerequisite-refusals', label: 'Prerequisite walls' },
      // T-725: the v1 replay and its match (admin only, gated in ROUTE_CAPABILITY).
      { href: '/replay', label: 'Replay v1' },
      { href: '/reports/trial-balance', label: 'Trial balance' },
      { href: '/reports/income-statement', label: 'Income statement' },
      { href: '/reports/balance-sheet', label: 'Balance sheet' },
      { href: '/reports/ap-aging', label: 'AP aging' },
      { href: '/reports/ar-aging', label: 'AR aging' },
      { href: '/reports/cash-flow', label: 'Cash flow' },
      { href: '/reports/store-comparison', label: 'Store comparison' },
      { href: '/reports/expense-items', label: 'Spending by item' },
      { href: '/reports/sales-rollup', label: 'Sales rollup' },
      { href: '/reports/service-speed', label: 'Service speed' },
      { href: '/reports/pos-reconciliation', label: 'POS reconciliation' },
      // T-628: reservations and the deposits held, read-only (the POS tablet owns them).
      { href: '/pos-reservations', label: 'POS reservations' },
      { href: '/pos-fixes', label: 'POS fixes' },
      // T-569: a copy of every POS v2 table before the 2027 clean-up, as CSV.
      { href: '/reports/pos-data', label: 'POS data download' },
      { href: '/reports/dual-run', label: 'Dual run' },
      // ⭐ DEF-139 — the screen worked and was tested but had no nav entry, so it was reachable
      // only by typing the URL. Same failure shape as this file's own header comment.
      { href: '/statutory-discounts', label: 'SC/PWD register' },
      { href: '/opening-balances/stock-count', label: 'Opening stock count' },
      { href: '/opening-balances/balance-sheet', label: 'Opening balance sheet' },
    ],
  },
  {
    label: 'Setup',
    icon: 'setup',
    links: [
      // DEF-181 / DEF-192 / T-227: `/settings` is the door to every other business setting; `nav-route-reachability` resolves its children transitively through it.
      // T-587 S3: Setup is three links on purpose. Position access defaults, Clock terminals, POS tablets, Kitchen stations, Menu hours,
      // Failed clock punches and Payroll rates left this group and are reached from the Settings page (each has a literal row there).
      { href: '/settings', label: 'Settings' },
      // ⭐ T-219 / DEF-167 — role assignment, store scope and capability grants were fully built
      // and tested with no screen at all, so a hired person could sign in (T-217) and then be
      // authorized for nothing.
      //
      // ⚠️ **This entry used to carry the line "Hiding a link is presentation; the gate is the
      // write" as a reason NOT to filter the nav. T-288 changed that** — Ian, 2026-09-12: *"do
      // both hide the menu and gate the reads."* A cashier on a shared counter tablet was shown
      // this link, and `/admin/users` rendered the roster to them. ⛔ The old line is still TRUE
      // and is not repealed: hiding alone is worthless. It is now paired with a real read gate
      // (`requirePageAccess`), and BOTH read the one `ROUTE_CAPABILITY` map so they cannot drift.
      { href: '/admin/users', label: 'Users and roles' },
      // ⭐ T-222 — until this shipped nothing in the codebase created a store; the four dev stores
      // were inserted by hand. ⚠️ Linked here on purpose: DEF-181 was precisely a screen that
      // shipped linked from nowhere, and this is the task that cites it.
      { href: '/admin/stores', label: 'Stores' },
    ],
  },
  {
    label: 'Super admin',
    icon: 'setup',
    links: [
      // T-781 WO-13: visible only to super_admin (EXACT_ROUTE_CAPABILITY['/admin'] = 'cross_org_access'); label 'Admin' keeps /admin/* breadcrumb prefix unchanged.
      { href: '/admin', label: 'Admin' },
    ],
  },
];
