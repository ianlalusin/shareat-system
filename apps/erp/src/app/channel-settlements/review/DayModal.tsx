'use client';
/**
 * UX batch §1e: the opened settlement day sits in a modal over the list instead of pushing the list down. The detail itself stays a server component (it is the `children`),
 * so every check and decision still happens on the server. Closing (Esc, the X, a click outside) goes back to the list address, which drops `?day=`.
 */
import { useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { Dialog } from '@/components/ui';

export function DayModal({ backHref, title, children }: { readonly backHref: string; readonly title: string; readonly children: ReactNode }) {
  const router = useRouter();
  const [open, setOpen] = useState(true);
  return (
    <Dialog
      open={open}
      onClose={() => {
        setOpen(false);
        router.push(backHref);
      }}
      title={title}
      size="xl"
    >
      {children}
    </Dialog>
  );
}
