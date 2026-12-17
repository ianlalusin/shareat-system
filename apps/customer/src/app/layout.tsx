import type { ReactNode } from 'react';
import type { Viewport } from 'next';
import { Baloo_2, Inter } from 'next/font/google';
import { AppShell, DemoBanner } from '@/components/app-shell';
import { CustomerProvider } from '@/data/provider';
import './globals.css';

const display = Baloo_2({ subsets: ['latin'], weight: ['500', '600', '700'], variable: '--font-display', display: 'swap' });
const body = Inter({ subsets: ['latin'], variable: '--font-body', display: 'swap' });

export const metadata = {
  title: 'Shareat Customer v2',
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${display.variable} ${body.variable}`}>
      <body>
        <CustomerProvider>
          <DemoBanner />
          <AppShell>{children}</AppShell>
        </CustomerProvider>
      </body>
    </html>
  );
}
