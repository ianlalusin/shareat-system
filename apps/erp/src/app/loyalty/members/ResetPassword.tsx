'use client';

import { useState, useTransition } from 'react';
import { Banner, Button } from '@/components/ui';
import { resetPasswordAction } from './actions';

/**
 * Reset password (T-734 S2). One click makes a temporary password and shows it ONCE on this screen, to read out to the member. It is never put in the address or the banner.
 * The member must choose their own the next time they sign in.
 */
export function ResetPassword({ memberId }: { memberId: string }) {
  const [shown, setShown] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <div className="space-y-2">
      <Button
        type="button"
        variant="secondary"
        icon={null}
        disabled={pending}
        onClick={() =>
          start(async () => {
            const r = await resetPasswordAction(memberId);
            setShown(r.ok ? r.temporaryPassword : null);
            setError(r.ok ? null : r.error);
          })
        }
      >
        Reset password
      </Button>
      {shown ? (
        <Banner tone="info">
          Temporary password: <strong className="font-mono">{shown}</strong>. Tell the member now; it is not shown again. They choose their own at the next sign-in.
        </Banner>
      ) : null}
      {error ? <Banner tone="error">{error}</Banner> : null}
    </div>
  );
}
