/**
 * Bespoke SharEat clean-outline SVG icon set (24×24 grid, 1.7px rounded strokes, zero boxes or fills).
 *
 * Uses explicit hex `<linearGradient>` paint servers (`se-grad-light` / `se-grad-dark`) mounted once by
 * `<ShareatIconDefs />` inside `AppShell`, with direct inline `<path>`/`<circle>` elements (no `<use>`
 * shadow DOM, which drops CSS-variable gradient stops in Chromium/WebView).
 */
import type { SVGProps } from 'react';

export type ShareatIconName =
  | 'today'
  | 'expenses'
  | 'ledger'
  | 'sales'
  | 'inventory'
  | 'commissary'
  | 'pos'
  | 'staff'
  | 'spark'
  | 'store'
  | 'peso'
  | 'bell'
  | 'clock'
  | 'system'
  | 'menu'
  | 'trade'
  | 'setup';

export function ShareatIconDefs() {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={0}
      height={0}
      aria-hidden="true"
      focusable="false"
      style={{ position: 'absolute', width: 0, height: 0, overflow: 'hidden', pointerEvents: 'none' }}
    >
      <defs>
        <linearGradient id="se-grad-light" x1="3" y1="3" x2="21" y2="21" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#14110f" />
          <stop offset="35%" stopColor="#2a0d0b" />
          <stop offset="72%" stopColor="#c90808" />
          <stop offset="100%" stopColor="#f01e1e" />
        </linearGradient>
        <linearGradient id="se-grad-dark" x1="3" y1="3" x2="21" y2="21" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#faf6ee" />
          <stop offset="40%" stopColor="#ff998f" />
          <stop offset="100%" stopColor="#ff2e24" />
        </linearGradient>
      </defs>
    </svg>
  );
}

function pathsFor(name: ShareatIconName) {
  switch (name) {
    case 'today':
      return (
        <>
          <path d="M12.6 2.8c.5 3.6 5.4 5.2 5.4 10a6 6 0 1 1-12 0c0-2.5 1.1-4.3 2.6-5.7-.1 2.1.8 3.2 2 3.5.1-2.9.6-5.3 2-7.8Z" />
          <path d="M12 18.8c1.4 0 2.4-1 2.4-2.3 0-1.4-1.2-2.2-1.8-3.2-.8.9-1.6 1.8-1.6 3.1 0 1.3.4 2.4 1 2.4Z" />
        </>
      );
    case 'expenses':
      return (
        <>
          <path d="M6 3.5h12v17l-2-1.4-2 1.4-2-1.4-2 1.4-2-1.4-2 1.4v-17Z" />
          <path d="M9.2 8.5h5.6M9.2 12h3.6" />
        </>
      );
    case 'ledger':
      return (
        <>
          <path d="M12 6.5c-2.2-1.8-5.4-2.3-8.5-1.5v13c3.1-.8 6.3-.3 8.5 1.5 2.2-1.8 5.4-2.3 8.5-1.5V5c-3.1-.8-6.3-.3-8.5 1.5Z" />
          <path d="M12 6.5v13" />
        </>
      );
    case 'sales':
      return (
        <>
          <path d="M3 17.5 8.5 12l3.8 3.2L20.5 6.5" />
          <path d="M15.2 6.5h5.3v5.3" />
        </>
      );
    case 'inventory':
      return (
        <>
          <path d="m12 3 8 4.6v8.8L12 21l-8-4.6V7.6L12 3Z" />
          <path d="m4 7.6 8 4.6 8-4.6M12 12.2V21" />
        </>
      );
    case 'commissary':
      return (
        <>
          <path d="M2.5 16.5V8.2c0-.9.7-1.7 1.6-1.7h9.4v10M13.5 9.5h4l3.5 3.6v3.4h-1.8" />
          <path d="M9.4 16.5h5.2" />
          <circle cx="7" cy="17.2" r="2.1" />
          <circle cx="17.2" cy="17.2" r="2.1" />
        </>
      );
    case 'pos':
      return (
        <>
          <path d="M4.5 15.5 6.2 6.3c.2-1 1.1-1.8 2.2-1.8h7.2c1.1 0 2 .8 2.2 1.8l1.7 9.2" />
          <path d="M3 15.5h18M9 19.5h6M12 15.5v4" />
        </>
      );
    case 'staff':
      return (
        <>
          <path d="M8.8 7.5V4.8a3.2 3.2 0 0 1 6.4 0v2.7l3 4-1.3 8.8H7.1L5.8 11.5l3-4Z" />
          <path d="M9.5 14.5h5" />
        </>
      );
    case 'spark':
      return <path d="M12 2.8c.7 5.2 4 8.5 9.2 9.2-5.2.7-8.5 4-9.2 9.2-.7-5.2-4-8.5-9.2-9.2 5.2-.7 8.5-4 9.2-9.2Z" />;
    case 'store':
      return (
        <>
          <path d="M3.2 9.2 5 4.5h14l1.8 4.7" />
          <path d="M3.2 9.2a2.9 2.9 0 0 0 5.8 0 3 3 0 0 0 6 0 2.9 2.9 0 0 0 5.8 0" />
          <path d="M5.2 12.2V20h13.6v-7.8" />
        </>
      );
    case 'peso':
      return (
        <>
          <path d="M8.5 20V4.5h5.2a4.3 4.3 0 0 1 0 8.6H8.5" />
          <path d="M5.5 7.5h13M5.5 10.2h13" />
        </>
      );
    case 'bell':
      return (
        <>
          <path d="M6.5 10.2a5.5 5.5 0 0 1 11 0c0 4 1.5 5.4 2.2 6.5H4.3c.7-1.1 2.2-2.5 2.2-6.5Z" />
          <path d="M10 19.6a2.1 2.1 0 0 0 4 0" />
        </>
      );
    case 'clock':
      return (
        <>
          <path d="M19.6 8.3A8.5 8.5 0 1 0 20.5 12" />
          <path d="M12 7.2V12l3.8 2.2" />
        </>
      );
    case 'system':
      return (
        <>
          <path d="m12 3.5 8.5 4.8L12 13 3.5 8.3 12 3.5Z" />
          <path d="m3.5 12.5 8.5 4.8 8.5-4.8" />
          <path d="m3.5 16.5 8.5 4.8 8.5-4.8" />
        </>
      );
    case 'menu':
      return (
        <>
          <path d="M4 16.8a8 8 0 0 1 16 0" />
          <path d="M12 6.2V9M2.8 19.8h18.4" />
        </>
      );
    case 'trade':
      return (
        <>
          <path d="M3.5 8h13.5M13.5 4.5 17 8l-3.5 3.5" />
          <path d="M20.5 16H7M10.5 12.5 7 16l3.5 3.5" />
        </>
      );
    case 'setup':
      return (
        <>
          <path d="M4 6.5h8.5M16.5 6.5H20M4 12h3.5M11.5 12H20M4 17.5h11.5M19.5 17.5H20" />
          <circle cx="14.5" cy="6.5" r="2" />
          <circle cx="9.5" cy="12" r="2" />
          <circle cx="17.5" cy="17.5" r="2" />
        </>
      );
  }
}

export function ShareatIcon({
  name,
  mono = false,
  className = '',
  ...props
}: SVGProps<SVGSVGElement> & { name: ShareatIconName; mono?: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={24}
      height={24}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      className={`se-icon${mono ? ' se-icon-mono' : ''}${className ? ` ${className}` : ''}`}
      {...props}
    >
      {pathsFor(name)}
    </svg>
  );
}
