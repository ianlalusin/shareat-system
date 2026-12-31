/**
 * SignalIcon - T-767 S1. The 8 signal icons from the approved design board: shape and colour both carry the meaning.
 * Each kind owns its fill and glyph tokens (globals.css), so no `currentColor`, no hex here (t334 guard). Server-safe, no hooks.
 * With `label` it stands alone (`role="img"`); without it, it sits inside a named button and is `aria-hidden`.
 */
import type { ReactNode } from 'react';

export type SignalKind = 'warning' | 'error' | 'help' | 'note' | 'done' | 'locked' | 'waiting' | 'offline';
export const SIGNAL_KINDS: readonly SignalKind[] = ['warning', 'error', 'help', 'note', 'done', 'locked', 'waiting', 'offline'];
/** The plain-English name of each kind: the default accessible name. */
export const SIGNAL_NAMES: Readonly<Record<SignalKind, string>> = {
  warning: 'Warning', error: 'Error', help: 'Help', note: 'Note', done: 'Done', locked: 'Locked', waiting: 'Waiting', offline: 'Not synced',
};

const v = (name: string) => `var(--${name})`;
const ROUND = { strokeLinecap: 'round', strokeLinejoin: 'round' } as const;

function plate(fill: string, glyph: string): ReactNode {
  return (
    <>
      <rect x="2" y="4" width="20" height="16" rx="3" fill={v(fill)} />
      <path d="M12 8v5" stroke={v(glyph)} strokeWidth="2.2" strokeLinecap="round" />
      <circle cx="12" cy="16.4" r="1.3" fill={v(glyph)} />
    </>
  );
}

const SHAPES: Record<SignalKind, ReactNode> = {
  warning: plate('signal-warning', 'signal-warning-glyph'),
  error: plate('signal-error', 'signal-error-glyph'),
  help: (
    <>
      <circle cx="12" cy="12" r="9.5" fill={v('info-soft')} stroke={v('info')} strokeWidth="1.75" />
      <path d="M9.6 9.6a2.5 2.5 0 1 1 3.4 2.3c-.7.3-1 .8-1 1.5v.3" fill="none" stroke={v('info')} strokeWidth="1.9" strokeLinecap="round" />
      <circle cx="12" cy="16.7" r="1.15" fill={v('info')} />
    </>
  ),
  // WO-36: the note is a "!" in the warning orange, so it never looks like the blue (?) help circle.
  note: (
    <>
      <circle cx="12" cy="12" r="9.5" fill={v('warning-soft')} stroke={v('warning-ink')} strokeWidth="1.75" />
      <path d="M12 7v6" stroke={v('warning-ink')} strokeWidth="2.2" strokeLinecap="round" />
      <circle cx="12" cy="16.6" r="1.25" fill={v('warning-ink')} />
    </>
  ),
  done: (
    <>
      <circle cx="12" cy="12" r="10" fill={v('success')} />
      <path d="M7.5 12.5l3 3 6-6.5" fill="none" stroke={v('signal-done-glyph')} strokeWidth="2.2" {...ROUND} />
    </>
  ),
  locked: (
    <>
      <rect x="5" y="11" width="14" height="10" rx="2" fill="none" stroke={v('muted')} strokeWidth="1.9" />
      <path d="M8 11V8a4 4 0 0 1 8 0v3M12 15v2.5" fill="none" stroke={v('muted')} strokeWidth="1.9" strokeLinecap="round" />
    </>
  ),
  waiting: (
    <>
      <circle cx="12" cy="12" r="9.5" fill={v('warning-soft')} stroke={v('warning-ink')} strokeWidth="1.75" />
      <path d="M12 7v5.2l3.2 2" fill="none" stroke={v('warning-ink')} strokeWidth="1.9" {...ROUND} />
    </>
  ),
  offline: (
    <>
      <path d="M7 18h10a4 4 0 0 0 .6-7.95A5.5 5.5 0 0 0 7 11.5 3.3 3.3 0 0 0 7 18Z" fill="none" stroke={v('muted')} strokeWidth="1.8" strokeLinejoin="round" />
      <path d="M4 4l16 16" stroke={v('signal-error')} strokeWidth="2" strokeLinecap="round" />
    </>
  ),
};

export function SignalIcon({ kind, size = 20, label }: { readonly kind: SignalKind; readonly size?: 16 | 20 | 24; readonly label?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      className="shrink-0"
      data-signal={kind}
      {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true, focusable: 'false' })}
    >
      {SHAPES[kind]}
    </svg>
  );
}
