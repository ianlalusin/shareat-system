/**
 * T-234 slice 1 — the phone (< 768) top bar: wordmark, ☰, a page-title slot, the signed-in
 * affordance. Server-rendered — the only client piece it needs is the ☰ button itself
 * (`MenuButton`, from `Sidebar.tsx`, which reads `SidebarProvider`'s context), so this file stays
 * a plain Server Component rather than becoming a client one for one button's sake.
 *
 * ⚠️ Rendered unconditionally at every width, hidden at ≥768 by CSS (`md:hidden`) rather than
 * branched on a client-guessed viewport — same reasoning as `Sidebar.tsx`'s persistent/drawer
 * split: the server-rendered markup must be identical regardless of the requesting viewport for
 * hydration to ever match it.
 *
 * ⚠️ No page-title content yet — there is no per-page title data plumbed into the shell in this
 * slice (that is slice 2's `PageHeader`, a different lane's file). The slot exists structurally
 * (a `<span>` reserved for it) so wiring a real title later is a one-line change here, not a new
 * layout.
 *
 * ⛔ Review round 2 SHOULD-FIX: a `<div>` carries no landmark role, so a phone's accessibility
 * tree had `main` alone — no banner, and correctly no navigation (the nav is behind ☰, exactly as
 * intended). `<header>` at the page's top level is the implicit ARIA `banner` landmark; no
 * `role="banner"` needed alongside it.
 *
 * ⭐ T-257/DEF-259 — the "Signed in" slot is now the sign-out control, not a label beside one.
 * `signOutAction` is a Server Action (`'use server'`), so a plain `<form action={signOutAction}>`
 * needs no client boundary — this file stays a Server Component, matching prior art already in
 * this codebase (`app/budgets/page.tsx`). docs/tasks/257-def-259-sign-out.md, "Placement decision".
 */
import { MenuButton, SignOutForm } from './Sidebar';
import { signOutLabel } from './sign-out-label';
import { AppSwitch } from './AppSwitch';
import { FreezeHeaderToggle } from './FreezeHeaderToggle';
import { HeaderStorePicker } from './HeaderStorePicker';
import { ThemeToggle } from './ThemeToggle';
import type { Theme } from './theme-state';

export function TopBar({ signedInAs, showAppSwitch = false, freezeHeader = 'on', stores = [], storeId = '', initialAll = false, chosen = true, orgWide = false, theme = 'light' }: { signedInAs: string | null; showAppSwitch?: boolean; freezeHeader?: 'on' | 'off'; stores?: { id: string; name: string }[]; storeId?: string; initialAll?: boolean; chosen?: boolean; orgWide?: boolean; theme?: Theme }) {
  return (
    <>
    {/* Ian 3 Dec 2026: the POS/ERP switch lives in the top bar, not the sidebar. Desktop: a slim right-aligned bar, only when the person can use the POS. */}
    <div className="erp-topbar sticky top-0 z-30 hidden items-center justify-end gap-3 border-b border-neutral-200 bg-surface px-4 py-2 dark:border-neutral-800 md:flex">
      {stores.length > 1 ? <HeaderStorePicker stores={stores} initialId={storeId} initialAll={initialAll} chosen={chosen} orgWide={orgWide} /> : null}
      <FreezeHeaderToggle initial={freezeHeader} />
      {showAppSwitch ? <AppSwitch current="erp" /> : null}
      <ThemeToggle initial={theme} />
    </div>
    <header className="erp-topbar shell-nav-row sticky top-0 z-30 flex h-14 items-center gap-2 border-b border-neutral-200 bg-surface px-2 dark:border-neutral-800 md:hidden">
      <MenuButton />
      <img src="/brand/logo-icon.png" alt="" width={32} height={32} className="brand-logo h-8 w-8 shrink-0" />
      <span className="font-display text-lg font-bold">
        Shar<span className="text-brand-ink">E</span>at
      </span>
      {showAppSwitch ? <AppSwitch current="erp" /> : null}
      {/* The page-title slot — empty until slice 2 wires a real value through. */}
      <span className="flex-1 truncate text-sm text-neutral-500" />
      <ThemeToggle initial={theme} />
      <SignOutForm>
        <button
          type="submit"
          className="shell-nav-row rounded-md px-2 text-xs text-neutral-500 hover:bg-neutral-100 hover:text-neutral-900 dark:hover:bg-neutral-900 dark:hover:text-neutral-100"
        >
          {signOutLabel(signedInAs)}
        </button>
      </SignOutForm>
    </header>
    {/* §6b: the same picker on the phone, in its own row under the header (44px select), same cookie. */}
    {stores.length > 1 ? (
      <div className="border-b border-neutral-200 bg-surface px-2 py-2 dark:border-neutral-800 md:hidden">
        <HeaderStorePicker stores={stores} initialId={storeId} initialAll={initialAll} chosen={chosen} orgWide={orgWide} />
      </div>
    ) : null}
    </>
  );
}
