import Link from 'next/link';

/** T-766 S2: the sign-in screen's way to the clock, on a tablet that has both jobs. Not rendered when the Clock is off. One tap, at least 44 px, no arrow. */
export function ClockInButton() {
  return (
    <Link href="/clock" data-clock-in className="flex min-h-11 w-full items-center justify-center rounded-md border border-surface-border px-4 py-2 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink">
      Clock in
    </Link>
  );
}
