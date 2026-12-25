'use client';

/** The goods form opened from the Waiting tab's "Add goods"; closing it drops the choice from the address. */
import type { ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { Dialog } from '@/components/ui';

export function ExtraGoods({ closeHref, children }: { closeHref: string; children: ReactNode }) {
  const router = useRouter();
  return (
    <Dialog open onClose={() => router.replace(closeHref)} title="Add goods" size="lg">
      {children}
    </Dialog>
  );
}
