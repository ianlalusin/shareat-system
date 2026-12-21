import type { ReactNode } from 'react';
import type { Viewport } from 'next';
import localFont from 'next/font/local';
import { AppShell, DemoBanner } from '@/components/app-shell';
import { CustomerProvider } from '@/data/provider';
import './globals.css';

// T-496 - fonts are committed woff2 files (./fonts, same as the ERP); the build never calls Google. Baloo 2 is Latin subset (titles); Plus Jakarta Sans is Latin + ₱ (U+20B1) subset (body), variable weight.
const display = localFont({ src: './fonts/baloo-2-latin-wght-normal.woff2', weight: '400 800', variable: '--font-display', display: 'swap' });
const body = localFont({ src: './fonts/plus-jakarta-sans-latin-peso-wght-normal.woff2', weight: '200 800', variable: '--font-body', display: 'swap' });

export const metadata = {
  title: 'SharEat',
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
