import Link from 'next/link';

const PRINT_LINK = 'inline-flex min-h-11 items-center rounded-full border border-surface-border bg-surface px-4 text-sm font-semibold text-ink hover:bg-canvas';

/** Goes to the printable count sheet. It does not print: the sheet's own button does. */
export function PrintLink({ href }: { readonly href: string }) {
  return (
    <Link href={href} className={PRINT_LINK}>
      Print
    </Link>
  );
}
