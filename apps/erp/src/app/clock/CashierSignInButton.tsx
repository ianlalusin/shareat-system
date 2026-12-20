import Link from 'next/link';

/** T-766 S2: the clock page's way to the cashier job, on a tablet that has both. Absent when POS is off (the caller does not render it). One tap, at least 44 px, no arrow. */
export function CashierSignInButton() {
  return (
    <Link href="/sign-in" data-cashier-sign-in className="inline-flex min-h-11 items-center justify-center rounded-md border border-surface-border px-4 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink">
      Cashier sign-in
    </Link>
  );
}
