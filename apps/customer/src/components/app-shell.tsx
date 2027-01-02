'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import { Receipt, Timer, User, Utensils, type LucideIcon } from 'lucide-react';
import { useNotice, useSession } from '@/data/provider';
import { showDemoBanner } from '@/lib/demo-banner';
import { useOnline } from '@/lib/use-online';
import { CallStaffButton } from './call-staff';
import { buttonClass, EmptyState, SkeletonRows, Strip } from './ui';

export function DemoBanner() {
  if (!showDemoBanner(usePathname())) return null;
  return <div className="bg-accent p-2 text-center text-xs font-medium text-accent-foreground">Demo - sample data, nothing is sent to the store</div>;
}

export function NoticeStrip() {
  const { notice, dismissNotice } = useNotice();
  if (!notice) return null;
  return (
    <div role="status" className="motion-item flex items-center justify-between gap-2 bg-primary px-4 py-2 text-sm font-medium text-primary-foreground">
      <span>{notice.text}</span>
      <button type="button" onClick={dismissNotice} className="min-h-[44px] px-2 text-sm underline">
        Dismiss
      </button>
    </div>
  );
}

/** Mockup: three tabs. The cart is its own screen, reached from the cart bar on the menu; feedback is offered when the visit ends (S2). */
const TABS: readonly { href: string; label: string; icon: LucideIcon }[] = [
  { href: '/menu', label: 'Menu', icon: Utensils },
  { href: '/orders', label: 'Orders', icon: Timer },
  { href: '/bill', label: 'Bill', icon: Receipt },
];

export function TabBar() {
  const pathname = usePathname() ?? '';
  return (
    <nav aria-label="Main" className="fixed inset-x-0 bottom-0 z-20 border-t border-border bg-card pb-[env(safe-area-inset-bottom)]">
      <ul className="mx-auto grid max-w-md grid-cols-3 md:max-w-3xl">
        {TABS.map(({ href, label, icon: Icon }) => {
          const active = pathname === href || pathname === `${href}/`;
          return (
            <li key={href}>
              <Link
                href={href}
                aria-current={active ? 'page' : undefined}
                className={`relative flex min-h-14 flex-col items-center justify-center gap-1 text-xs font-semibold transition-colors duration-150 ease-out motion-reduce:transition-none ${active ? 'text-primary' : 'text-muted-foreground'}`}
              >
                {active ? <span aria-hidden="true" className="absolute inset-x-8 top-0 h-1 rounded-b-full bg-primary" /> : null}
                <Icon className="h-5 w-5" aria-hidden="true" />
                {label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

/** The store and table, with Call staff beside them (mockup top bar). Before a table is joined it is just the brand. */
function TopBar() {
  const { session } = useSession();
  return (
    <header className="flex min-h-14 items-center justify-between gap-2 py-2 pl-4 pr-2">
      {session ? (
        <div className="min-w-0 leading-tight">
          <Link href="/menu" className="block truncate font-display text-lg font-bold">
            {session.store.name}
          </Link>
          <span className="block truncate text-sm text-muted-foreground">{session.tableLabel}</span>
        </div>
      ) : (
        <Link href="/" className="flex min-h-[44px] items-center font-display text-lg font-bold text-primary">
          SharEat
        </Link>
      )}
      <div className="flex shrink-0 items-center">
        {session ? <CallStaffButton /> : null}
        <Link href="/account" aria-label="Account" title="Account" className="flex h-11 w-11 items-center justify-center rounded-full hover:bg-muted">
          <User className="h-5 w-5" aria-hidden="true" />
        </Link>
      </div>
    </header>
  );
}

/** Page frame: top bar, offline strip, notice strip, one centred column (phone width; a little wider on a tablet), bottom tabs once a table is joined. */
export function AppShell({ children }: { children: ReactNode }) {
  const { session } = useSession();
  const pathname = usePathname() ?? '';
  const online = useOnline();
  const inCart = pathname === '/cart' || pathname === '/cart/';
  const onJoin = pathname === '/' || pathname === '/join' || pathname === '/join/';
  const tabs = session && !inCart;
  return (
    <div className="mx-auto flex min-h-dvh max-w-md flex-col md:max-w-3xl">
      {inCart || (!session && onJoin) ? null : <TopBar />}
      {online || inCart ? null : (
        <Strip tone="off" className="rounded-none">
          No signal. You can still look. Send your order when you are back online.
        </Strip>
      )}
      <NoticeStrip />
      <main key={pathname} className={`motion-screen flex-1 ${inCart ? '' : `px-4 pt-2 ${tabs ? 'pb-32' : 'pb-8'}`}`}> {/* spacing-ok: bottom-tab-bar clearance, pb-32 clears the fixed bar */}
        {children}
      </main>
      {tabs ? <TabBar /> : null}
    </div>
  );
}

/** Shows the screen only for a joined table; after a closed table (410) shows Thank you + Rate us; otherwise points back to join. */
export function RequireSession({ children }: { children: ReactNode }) {
  const { session, finished, ready } = useSession();
  if (!ready) return <SkeletonRows rows={3} label="Loading" />;
  if (!session && finished) {
    return (
      <EmptyState icon={<Utensils aria-hidden="true" />} title="Thank you!" hint="Your visit has ended. Still at the table? Ask your server for a new slip.">
        <div className="flex w-full flex-col gap-2">
          {finished.rated ? null : (
            <Link href="/feedback" className={buttonClass('primary', 'w-full')}>
              Rate us
            </Link>
          )}
          <Link href="/" className={buttonClass('ghost', 'w-full')}>
            Join
          </Link>
        </div>
      </EmptyState>
    );
  }
  if (!session) {
    return (
      <EmptyState icon={<Utensils aria-hidden="true" />} title="Join a table first" hint="Enter the 6-character PIN from your table, or scan the table QR code.">
        <Link href="/" className={buttonClass()}>
          Join
        </Link>
      </EmptyState>
    );
  }
  return <>{children}</>;
}
