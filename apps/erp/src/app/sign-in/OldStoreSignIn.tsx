'use client';

/**
 * T-667 S2 - the old store email + password sign-in (T-304), demoted to one small link. Retired by T-667 S9 once production shows no
 * recent use (precheck P1). It cannot be shown conditionally: that would be a pre-sign-in database read (DEF-333), so it is always a link.
 * Nothing here is the main way in: the tablet set-up and the email sign-in are.
 */
import { useState } from 'react';
import { Button } from '@/components/ui';
import { TerminalSignInForm } from './TerminalSignInForm';

export function OldStoreSignIn({ next }: { next: string }) {
  const [open, setOpen] = useState(false);
  if (open) return <TerminalSignInForm next={next} />;
  return (
    <p className="text-center text-xs">
      <Button type="button" variant="ghost" onClick={() => setOpen(true)}>
        Old store sign-in
      </Button>
    </p>
  );
}
