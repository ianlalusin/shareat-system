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
  return (
    <Segmented
      label="Dashboard look"
      value={look}
      options={OPTIONS}
      busy={pending}
      onPick={(v) => {
        writeDashLookCookie(v);
        start(() => router.refresh());
      }}
    />
  );
}
