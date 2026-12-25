import type { Metadata } from 'next';
import type { ReactNode } from 'react';

/** T-785 S3: "Add to home screen" on the stockroom phone opens `/stockroom` full screen. */
export const metadata: Metadata = {
  title: 'Stockroom',
  manifest: '/stockroom.webmanifest',
  appleWebApp: { capable: true, title: 'Stockroom' },
};

export default function StockroomLayout({ children }: { children: ReactNode }) {
  return children;
}
