/**
 * Ian, 3 Dec 2026: "the back to pos button can be back to erp too no new button is needed on POS" and
 * "so switching is 1 place it can also be a toggle and be relocated so it does not eat sidebar space".
 *
 * ONE switch for both apps: a compact "POS | ERP" segmented pill, the current app highlighted. Used in the ERP top bar and the POS top bar.
 * Plain anchors (a full navigation between the two apps). Presentation only: /pos and the ERP gate themselves.
 * The caller decides whether to render it at all (ERP: `backToPosVisible`; POS: holds an ERP screen).
 */

export function AppSwitch({ current, erpHref = '/', posHref = '/pos', menuItems = false }: { current: 'pos' | 'erp'; erpHref?: string; posHref?: string; /** Inside a roving-focus menu: mark both links as menu items. */ menuItems?: boolean }) {
  return (
    <div role="group" aria-label="Switch app" data-testid="app-switch" className="inline-flex items-center gap-0.5 rounded-full border border-neutral-200 bg-surface p-0.5 dark:border-neutral-800">
      <a href={posHref} {...(menuItems ? { 'data-menu-item': '' } : {})} data-testid="app-switch-pos" aria-current={current === 'pos' ? 'page' : undefined} className={current === 'pos' ? 'inline-flex min-h-11 min-w-12 items-center justify-center rounded-full px-3 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink focus-visible:ring-offset-1 bg-brand-ink text-white' : 'inline-flex min-h-11 min-w-12 items-center justify-center rounded-full px-3 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink focus-visible:ring-offset-1 text-neutral-700 hover:bg-neutral-100 dark:text-neutral-300 dark:hover:bg-neutral-900'}>
        POS
      </a>
      <a href={erpHref} {...(menuItems ? { 'data-menu-item': '' } : {})} data-testid="app-switch-erp" aria-current={current === 'erp' ? 'page' : undefined} className={current === 'erp' ? 'inline-flex min-h-11 min-w-12 items-center justify-center rounded-full px-3 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink focus-visible:ring-offset-1 bg-brand-ink text-white' : 'inline-flex min-h-11 min-w-12 items-center justify-center rounded-full px-3 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink focus-visible:ring-offset-1 text-neutral-700 hover:bg-neutral-100 dark:text-neutral-300 dark:hover:bg-neutral-900'}>
        ERP
      </a>
    </div>
  );
}
