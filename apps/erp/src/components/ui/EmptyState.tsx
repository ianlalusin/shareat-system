/**
 * EmptyState — T-387 S3 (expanded to 15 domain-matched inline illustrations).
 * Drawn in `currentColor` and semantic token classes only (no raw hex, no stock Tailwind hues).
 * Animations live inside the `@media (prefers-reduced-motion: no-preference)` block in `app/globals.css`.
 * Page content, not a live region. No `'use client'`, no hooks (Guard 10).
 */
import type { ReactNode } from 'react';

export type EmptyStateIllustration =
  | 'truck'
  | 'flame'
  | 'magnifier'
  | 'camera'
  | 'calendar'
  | 'document'
  | 'receipt'
  | 'shield'
  | 'inbox'
  | 'clipboard'
  | 'boxes'
  | 'kitchen'
  | 'wallet'
  | 'store'
  | 'register';

export interface EmptyStateProps {
  readonly illustration: EmptyStateIllustration;
  readonly title: string;
  readonly body?: string;
  readonly action?: ReactNode;
  /** T-583: `sm` draws the same picture at 60x45 with tighter spacing, for a card. */
  readonly size?: 'md' | 'sm';
}

function Illustration({ name, size }: { readonly name: EmptyStateIllustration; readonly size: 'md' | 'sm' }) {
  return (
    <svg
      aria-hidden="true"
      data-illustration={name}
      viewBox="0 0 120 90"
      fill="none"
      stroke="currentColor"
      strokeWidth={2.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={size === 'sm' ? 'h-[45px] w-[60px] text-ink' : 'h-[90px] w-[120px] text-ink'}
    >
      {name === 'truck' ? (
        <>
          <g className="empty-truck">
            <path d="M18 34h48v28H18zM66 42h16l10 10v10H66" />
            <circle cx="32" cy="66" r="6" className="fill-surface" />
            <circle cx="80" cy="66" r="6" className="fill-surface" />
          </g>
          <path d="M6 76h108" strokeDasharray="6 6" className="text-muted" />
        </>
      ) : null}
      {name === 'flame' ? (
        <>
          <path d="M22 52h76M28 60h64M34 68h52" />
          <g className="empty-flame">
            <path
              d="M60 18s12 10 12 22a12 12 0 0 1-24 0c0-6 5-9 5-9s1 5 4 6c0-8 3-13 3-19z"
              className="fill-danger-surface stroke-danger"
            />
          </g>
        </>
      ) : null}
      {name === 'magnifier' ? (
        <g className="empty-scan">
          <circle cx="52" cy="40" r="20" className="fill-surface" />
          <path d="m67 55 18 18" />
          <path d="M44 40h16" className="text-muted" />
        </g>
      ) : null}
      {name === 'camera' ? (
        <>
          <path d="M24 32h14l5-8h34l5 8h14a4 4 0 0 1 4 4v32a4 4 0 0 1-4 4H24a4 4 0 0 1-4-4V36a4 4 0 0 1 4-4z" className="fill-surface" />
          <circle cx="60" cy="52" r="13" />
          <g className="empty-pulse">
            <circle cx="60" cy="52" r="5" className="fill-danger-surface stroke-danger" />
          </g>
          <circle cx="84" cy="40" r="2" className="fill-brand stroke-brand" />
        </>
      ) : null}
      {name === 'calendar' ? (
        <>
          <g className="empty-float">
            <rect x="26" y="24" width="68" height="50" rx="6" className="fill-surface" />
            <path d="M26 38h68M44 17v12M76 17v12" />
            <path d="M42 50h8M56 50h8M70 50h8M42 62h8M56 62h8" className="text-muted" />
            <circle cx="74" cy="62" r="3" className="fill-danger-surface stroke-danger" />
          </g>
        </>
      ) : null}
      {name === 'document' ? (
        <g className="empty-float">
          <path d="M36 16h34l18 18v40a4 4 0 0 1-4 4H36a4 4 0 0 1-4-4V20a4 4 0 0 1 4-4z" className="fill-surface" />
          <path d="M70 16v18h18" />
          <path d="M44 46h32M44 56h32M44 66h20" className="text-muted" />
        </g>
      ) : null}
      {name === 'receipt' ? (
        <g className="empty-float">
          <path d="M36 16h48v58l-8-5-8 5-8-5-8 5-8-5-8 5V16z" className="fill-surface" />
          <path d="M46 30h28M46 42h28M46 54h16" className="text-muted" />
          <circle cx="72" cy="54" r="3" className="fill-danger-surface stroke-danger" />
        </g>
      ) : null}
      {name === 'shield' ? (
        <g className="empty-pulse">
          <path d="M60 16 90 27v21c0 16-12 26-30 32-18-6-30-16-30-32V27L60 16z" className="fill-surface" />
          <path d="m47 47 9 9 18-18" className="stroke-brand" />
        </g>
      ) : null}
      {name === 'inbox' ? (
        <>
          <path d="M22 48h20l6 10h24l6-10h20v24a4 4 0 0 1-4 4H26a4 4 0 0 1-4-4V48z" className="fill-surface" />
          <path d="M22 48 34 26h52l12 22" />
          <g className="empty-float">
            <path d="M60 16v22m0 0-7-7m7 7 7-7" className="stroke-brand" />
          </g>
        </>
      ) : null}
      {name === 'clipboard' ? (
        <g className="empty-float">
          <rect x="30" y="22" width="60" height="54" rx="5" className="fill-surface" />
          <rect x="46" y="15" width="28" height="12" rx="3" className="fill-surface" />
          <path d="M44 42h32M44 54h32M44 66h18" className="text-muted" />
          <path d="m44 42 4 4 6-7" className="stroke-brand" />
        </g>
      ) : null}
      {name === 'boxes' ? (
        <>
          <path d="M18 50h36v26H18zM66 50h36v26H66z" className="fill-surface" />
          <path d="M36 50v10M84 50v10" className="text-muted" />
          <g className="empty-float">
            <path d="M42 22h36v26H42z" className="fill-surface" />
            <path d="M60 22v10" className="stroke-brand" />
          </g>
        </>
      ) : null}
      {name === 'kitchen' ? (
        <>
          <path d="M28 48h64v12a18 18 0 0 1-18 18H46a18 18 0 0 1-18-18V48z" className="fill-surface" />
          <path d="M20 48h80M24 58h4M92 58h4" />
          <g className="empty-float">
            <path d="M46 38c0-6 5-6 5-12M60 38c0-6 5-6 5-12M74 38c0-6 5-6 5-12" className="text-muted" />
          </g>
        </>
      ) : null}
      {name === 'wallet' ? (
        <>
          <rect x="20" y="30" width="76" height="44" rx="7" className="fill-surface" />
          <path d="M20 42h76" className="text-muted" />
          <rect x="74" y="48" width="26" height="14" rx="4" className="fill-surface" />
          <g className="empty-coin">
            <circle cx="52" cy="20" r="8" className="fill-danger-surface stroke-danger" />
          </g>
        </>
      ) : null}
      {name === 'store' ? (
        <>
          <g className="empty-float">
            <path d="M22 36 28 20h64l6 16" className="fill-surface" />
            <path d="M22 36c0 5 4 8 9.5 8s9.5-3 9.5-8c0 5 4 8 9.5 8s9.5-3 9.5-8c0 5 4 8 9.5 8s9.5-3 9.5-8c0 5 4 8 9.5 8s9.5-3 9.5-8" className="fill-danger-surface stroke-danger" />
          </g>
          <path d="M28 44v30h64V44M20 74h80" />
          <path d="M52 74V56h16v18" className="text-muted" />
        </>
      ) : null}
      {name === 'register' ? (
        <>
          <rect x="24" y="42" width="72" height="32" rx="4" className="fill-surface" />
          <path d="M24 62h72" className="text-muted" />
          <path d="M36 52h6M48 52h6M60 52h6M72 52h12" className="text-muted" />
          <g className="empty-pulse">
            <rect x="44" y="22" width="32" height="14" rx="2" className="fill-danger-surface stroke-danger" />
          </g>
          <path d="M60 36v6" />
        </>
      ) : null}
    </svg>
  );
}

export function EmptyState({ illustration, title, body, action, size = 'md' }: EmptyStateProps) {
  const sm = size === 'sm';
  return (
    <div className={sm ? 'flex flex-col items-center gap-1 p-4 text-center' : 'flex flex-col items-center gap-2 rounded-[20px] border border-dashed border-surface-border p-8 text-center'}>
      <Illustration name={illustration} size={sm ? 'sm' : 'md'} />
      <b className={sm ? 'text-sm font-bold text-ink' : 'text-lg font-bold text-ink'}>{title}</b>
      {body ? <p className={sm ? 'text-xs text-muted text-balance' : 'text-sm text-muted'}>{body}</p> : null}
      {action ?? null}
    </div>
  );
}
