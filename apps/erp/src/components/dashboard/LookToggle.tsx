'use client';

import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { Segmented } from '@/components/ui/Segmented';
import { writeDashLookCookie, type DashLook } from './dash-look';

const OPTIONS: readonly { value: DashLook; label: string }[] = [
  { value: 'classic', label: 'Classic' },
  { value: 'compact', label: 'Compact' },
  { value: 'board', label: 'Board' },
];

/** UIUX S3: pick the dashboard look. Writes the cookie, shows the pick at once, then asks the server to render the same loaded data again in that look. */
export function LookToggle({ look }: { look: DashLook }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  // React 18: shown only while pending, so a failed refresh falls back to the server's `look`.
  const [picked, setPicked] = useState<DashLook | null>(null);
  // Not `busy`: that disables every segment and drops a keyboard user's focus. Picks are ignored until the refresh lands.
  return (
    <span aria-busy={pending} className={`inline-flex ${pending ? 'opacity-60' : ''}`}>
      <Segmented
        label="Dashboard look"
        value={pending && picked ? picked : look}
        options={OPTIONS}
        onPick={(v) => {
          if (pending) return;
          writeDashLookCookie(v);
          setPicked(v);
          start(() => router.refresh());
        }}
      />
    </span>
  );
}
