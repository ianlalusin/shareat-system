'use client';

import { useRouter } from 'next/navigation';
import { useTransition } from 'react';
import { Segmented } from '@/components/ui/Segmented';
import { writeDashLookCookie, type DashLook } from './dash-look';

const OPTIONS: readonly { value: DashLook; label: string }[] = [
  { value: 'classic', label: 'Classic' },
  { value: 'compact', label: 'Compact' },
  { value: 'board', label: 'Board' },
];

/** UIUX S3: pick the dashboard look. Writes the cookie, then asks the server to render the same loaded data again in that look. */
export function LookToggle({ look }: { look: DashLook }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  // Not `busy`: that disables every segment and drops a keyboard user's focus. Picks are ignored until the refresh lands.
  return (
    <span aria-busy={pending} className={`inline-flex ${pending ? 'opacity-60' : ''}`}>
      <Segmented
        label="Dashboard look"
        value={look}
        options={OPTIONS}
        onPick={(v) => {
          if (pending) return;
          writeDashLookCookie(v);
          start(() => router.refresh());
        }}
      />
    </span>
  );
}
