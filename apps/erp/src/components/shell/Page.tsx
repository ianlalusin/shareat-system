/**
 * **The one container every route uses.** T-234 slice 2, `docs/tasks/234-responsive-shell-sidebar-nav.md` §3.
 *
 * ## ⛔ Why one container, and why few widths (now one: see T-384 S2a below)
 *
 * Before this, page width was ad hoc: 101 routes chose between six different `max-w-*` values with
 * no rule behind any of them — `5xl` ×48, `4xl` ×32, `3xl` ×13, `md` ×3, `6xl` ×3, `2xl` ×2. A
 * report and a two-field form were the same width; two sibling lists were not. The density is the
 * rule those six were standing in for, and it is chosen by what the page IS, never by what it
 * happens to be today (§3.2, as amended 2026-09-08).
 *
 * ## ⚠️ This renders a `<div>`, NOT a `<main>` — deliberately
 *
 * Slice 1's `AppShell` owns the single `<main>` landmark for the document. Every page used to BE a
 * `<main>`, so if this one were too we would ship two per document — an invalid landmark structure
 * and an a11y defect that no test in this repo would have caught. Settled with lane E before either
 * slice was built. ⛔ Do not "tidy" this into a `<main>`.
 *
 * ## T-384 S2a (2026-10-08): one width
 *
 * Ian: "i want all forms to adjust based on screen size and always use full width". So `form` is
 * gone from `PageDensity` (any `density="table"` stops compiling), and `table` and `wide` carry no
 * cap: the content box is the viewport minus the sidebar and the page padding, at every size.
 * `wide` is kept as a documented alias of `table`; it is identical to it now. `narrow` stays for
 * the sign-in, setup and clock cards. Forms adapt to the space with `FormGrid` and `Field`
 * (`components/ui/FormGrid.tsx`).
 */
import type { ReactNode } from 'react';
import { PageDescription } from './PageDescription';

export type PageDensity = 'narrow' | 'table' | 'wide';

/**
 * ⛔ `narrow` HAS NO CALLER TODAY, and that is recorded rather than left to be found.
 *
 * The only three `max-w-md` pages are `/sign-in`, `/setup` and `/clock`, and all three are
 * pre-session or kiosk screens that own their own layout and are allowlisted out of the sweep. It
 * is kept because the next confirmation or single-field screen is its first caller and the
 * alternative is that page inventing a seventh width. **A documented intent with a written reason
 * is a different thing from a silent orphan** — if you are reading this because nothing uses it,
 * that is expected, not a leftover.
 */
const WIDTH: Record<PageDensity, string> = {
  /** 28rem — a single field or a confirmation. */
  narrow: 'max-w-md',
  /** No cap: every page uses the full width (Ian, 2026-10-08). The default. */
  table: '',
  /** Alias of `table`, kept so the 14 report pages are not churned. Identical to `table` now. */
  wide: '',
};

export interface PageProps {
  readonly density: PageDensity;
  /** Presentation only; never changes route access or record content. */
  readonly view?: 'dashboard' | 'detail';
  /** Independent record sections may share a row; tables and document-wide content retain full width. */
  readonly sectioned?: boolean;
  /**
   * ⚠️ Optional, and the T-234 sweep passes NEITHER this nor `actions`.
   *
   * All 101 routes already render their own heading, and they are not uniform — some carry a
   * breadcrumb, a description, a status badge, or the title inside a flex row with a button. Moving
   * them into this prop is a content change, which slice 2's own invariant forbids (§3.4.3), and it
   * is the same reason the two-column detail aside was dropped from this slice. `PageHeader` exists
   * for new pages and for a later, deliberate pass; the candidates are nominated in T-234's report.
   */
  readonly title?: string;
  readonly description?: ReactNode;
  /** Optional breadcrumb rendered ABOVE the title, e.g. `<><a href="/settings">Settings</a> / X</>`. Needs `title`. */
  readonly crumb?: ReactNode;
  readonly actions?: ReactNode;
  /**
   * The page's own vertical rhythm, carried forward verbatim so the sweep changed width and
   * padding and nothing else.
   *
   * Across the **132 wrappers** swept (98 routes; 34 of them have early-return branches with a
   * wrapper of their own): the old 24 px stack ×86 (the default, so those pass nothing; T-687 made the default 16 px at every width), `space-y-4` ×9,
   * `space-y-8` ×8 (a zone), and **29 with no vertical spacing at all**, which pass `className=""`.
   *
   * ⛔ **That empty string is load-bearing, not noise.** `??` treats `''` as a value and only
   * `undefined` as absent, so omitting the prop on those 29 would silently add 24 px of spacing to
   * pages that never had any — a third visual change nobody approved. It was missed twice: once
   * per-file, once per-branch, because 17 of the 29 are early returns whose parent page DID have
   * spacing. If you are tempted to "clean up" a `className=""`, this is what it is doing.
   *
   * ⚠️ A 20 px stack exists in this app exactly once, on `/clock`, which is allowlisted and never
   * swept — so no caller passes it and you will not find one.
   */
  readonly className?: string;
  readonly children: ReactNode;
}

export function Page({ density, view, sectioned = false, title, description, crumb, actions, className, children }: PageProps) {
  return (
    <div
      data-view={view}
      data-sectioned={sectioned || undefined}
      // ⚠️ `w-full` matters: without it a short page inside a flex shell can shrink-to-fit and the
      // `mx-auto` centring silently stops applying.
      className={`erp-page mx-auto w-full${WIDTH[density] ? ` ${WIDTH[density]}` : ''} px-4 py-4 ${className ?? 'space-y-4'}`}
    >
      {title !== undefined && (
        <PageHeader title={title} description={description} crumb={crumb} actions={actions} />
      )}
      {children}
    </div>
  );
}

export interface PageHeaderProps {
  readonly title: string;
  readonly description?: ReactNode;
  readonly crumb?: ReactNode;
  readonly actions?: ReactNode;
  /**
   * T-674 S0: on a phone the buttons WRAP in a row under the title instead of swiping sideways (a swipe strip clips a page's own wrapped group of links).
   * Off = the T-652 swipe strip, which every page not yet moved to the kit keeps.
   */
  readonly wrapActions?: boolean;
  /**
   * A search form that sits IN the title row: md+ title, search, actions on one line; a phone gets title + actions on the first row and the search
   * full width on the second. Pass the form with its input and submit button already on one line.
   */
  readonly search?: ReactNode;
}

/**
 * Title and actions in one row; the description under it.
 *
 * ⭐ T-652 (Ian, 28 Nov 2026: "on every page that has buttons on header or top stick these buttons on top"): **when `actions` is set, the title and the
 * buttons stay on screen while the page scrolls.** The row is `sticky` (`top-14` on a phone, under the 56 px TopBar; `md:top-0` where the TopBar is gone),
 * `z-20` (under the TopBar's z-30 and under every dialog and toast, which are z-50), on the workspace's own background with a hairline under it so
 * content does not show through. The crumb and the description scroll away. A header WITHOUT actions has nothing to keep on screen and is unchanged.
 *
 * ⚠️ A sticky element sticks only inside its parent's box, so the sticky header's wrapper is `display: contents`: its row is then a child of the page's
 * own box and sticks for the whole page. (A normal wrapper would end right after the description and the row would unstick at once.)
 *
 * ⚠️ **md+ wraps; a phone swipes.** (DEF-199: a row that cannot wrap made twelve routes scroll sideways at 390 px; here the scrolling is confined to the actions strip.) Below md the sticky row stays ONE line: the title clamps to two lines at most and the buttons scroll sideways (`flex-nowrap overflow-x-auto`); md+ they wrap.
 */
export const STICKY_HEADER_ROW =
  'sticky top-14 z-20 -mx-4 flex flex-nowrap items-center justify-between gap-x-4 gap-y-2 border-b border-[var(--workspace-border)] bg-[var(--workspace)] px-4 py-2 md:top-0 md:flex-wrap';

/** T-674 S0: the same sticky row, but it wraps on a phone, so the buttons sit in their own row under the title. */
export const STICKY_HEADER_ROW_WRAP =
  'sticky top-14 z-20 -mx-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-[var(--workspace-border)] bg-[var(--workspace)] px-4 py-2 md:top-0';

export function PageHeader({ title, description, crumb, actions, wrapActions = false, search }: PageHeaderProps) {
  if (!actions) {
    const row = (
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        {/* basis-[16rem]: without a basis the row never wraps and a phone squeezes the title (T-589 B6). */}
        <div className="min-w-0 flex-1 basis-[16rem]">
          <h1 className="text-2xl font-semibold">{title}</h1>
          {description && <PageDescription className="mt-1">{description}</PageDescription>}
        </div>
      </div>
    );
    // No crumb: the row alone, so every existing header's markup is unchanged.
    if (!crumb) return row;
    return (
      <div>
        <p className="text-xs text-neutral-500 dark:text-neutral-400">{crumb}</p>
        {row}
      </div>
    );
  }
  return (
    <div className="contents" data-page-header>
      {crumb && <p className="text-xs text-neutral-500 dark:text-neutral-400">{crumb}</p>}
      <div className={wrapActions || search ? STICKY_HEADER_ROW_WRAP : STICKY_HEADER_ROW} data-sticky-header>
        {/* Below md: up to two lines (line-clamp-2), the full title on hover; md+: the whole title, wrapping. */}
        {search ? (
          <h1 title={typeof title === 'string' ? title : undefined} className="order-1 min-w-0 flex-1 basis-[7rem] text-2xl font-semibold md:basis-[12rem]">{title}</h1>
        ) : wrapActions ? (
          <h1 title={typeof title === 'string' ? title : undefined} className="min-w-0 flex-1 basis-[12rem] text-2xl font-semibold max-md:basis-full">{title}</h1>
        ) : (
          <h1 title={typeof title === 'string' ? title : undefined} className="line-clamp-2 min-w-0 max-w-[55%] flex-1 basis-[7rem] text-2xl font-semibold md:line-clamp-none md:max-w-none md:basis-[12rem]">{title}</h1>
        )}
        {/* Below md the buttons stay on the ONE line and swipe sideways; md+ they wrap. */}
        {search ? (
          <>
            <div className="order-3 w-full md:order-2 md:w-96" data-header-search>{search}</div>
            <div className="order-2 flex min-w-0 flex-wrap items-center gap-2 md:order-3" data-wrap-actions>{actions}</div>
          </>
        ) : wrapActions ? (
          <div className="flex min-w-0 flex-wrap items-center gap-2 max-md:w-full" data-wrap-actions>{actions}</div>
        ) : (
          <div className="flex min-w-0 flex-nowrap items-center gap-2 overflow-x-auto md:flex-wrap md:overflow-visible" data-sticky-actions>{actions}</div>
        )}
      </div>
      {description && <PageDescription className="mt-1">{description}</PageDescription>}
    </div>
  );
}
