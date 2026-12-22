/**
 * Banner — T-387 S3. `role="alert"` for error, `role="status"` for the rest; one inline icon per tone (colour is
 * never the sole channel). Optional `fieldId` + `fieldLabel` renders a "Go to <label>" anchor to the field.
 * No `'use client'`, no hooks (Guard 10). Tokens only (Guards 7-9): warning text is `text-warning-ink`, error is
 * the soft surface `bg-danger-surface`.
 * T-767 S4 (Ian, 20 Dec: "hide long explanations, errors and other texts in these icons"): a plain-text message over 90 characters on
 * an error, warning or info banner shows only its first sentence, and the rest sits verbatim in a signal tip ("More about this").
 * The rest is also in the live region as sr-only text, so a screen reader still announces the whole message; the tip is `quiet` (hidden from
 * the screen-reader tree, no aria-describedby) so that text is heard once, not twice. `full` turns this off
 * (POS, receipts and print views keep every word). JSX children are never split. Success never splits.
 */
import type { ReactNode } from 'react';
import { SignalTip } from './SignalTip';

export type BannerTone = 'error' | 'warning' | 'success' | 'info';

export interface BannerProps {
  readonly tone: BannerTone;
  readonly children?: ReactNode;
  readonly fieldId?: string;
  readonly fieldLabel?: string;
  readonly className?: string;
  /** Show the whole text, never split off a tip. Set on POS, staff, clock, tablet-setup and sign-in surfaces and on print views. */
  readonly full?: boolean;
  /** Extra explanation hidden inside a SignalTip for JSX banners (whose markup prevents auto-splitting); still kept in sr-only for screen readers. */
  readonly detail?: ReactNode;
}

const LONG_TEXT = 90;
const MIN_FIRST = 20;
const TIP_KIND = { error: 'error', warning: 'warning', info: 'help' } as const;

/** The text of a plain-string message (one string child, e.g. `{error}` or a template literal), else null. JSX with markup or several parts is never split. */
function plainText(children: ReactNode): string | null {
  return typeof children === 'string' ? children : null;
}

/** [first sentence, rest] when the text is long and has a split point at least MIN_FIRST characters in; else null. */
export function splitBannerText(text: string): readonly [string, string] | null {
  const t = text.trim();
  if (t.length <= LONG_TEXT) return null;
  for (const m of t.matchAll(/[.?!] /g)) {
    if (m.index < MIN_FIRST) continue;
    const rest = t.slice(m.index + 2).trim();
    return rest ? [t.slice(0, m.index + 1), rest] : null;
  }
  return null;
}

const TONE_CLASSES: Readonly<Record<BannerTone, string>> = {
  error: 'bg-danger-surface text-danger',
  warning: 'bg-warning-soft text-warning-ink',
  success: 'bg-success-soft text-success',
  info: 'bg-info-soft text-info',
};

function Icon({ tone }: { readonly tone: BannerTone }) {
  const common = {
    'aria-hidden': true as const,
    width: 20,
    height: 20,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 2,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    className: 'mt-0.5 shrink-0',
  };
  switch (tone) {
    case 'error':
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="9" />
          <path d="M12 7v6M12 16.5v.5" />
        </svg>
      );
    case 'warning':
      return (
        <svg {...common}>
          <path d="M12 3 2 20h20z" />
          <path d="M12 10v4M12 17v.5" />
        </svg>
      );
    case 'success':
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="9" />
          <path d="m8 12.5 3 3 5-6" />
        </svg>
      );
    case 'info':
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="9" />
          <path d="M12 11v6M12 7.5v.5" />
        </svg>
      );
  }
}

export function Banner({ tone, children, fieldId, fieldLabel, className, full, detail }: BannerProps) {
  const text = full || tone === 'success' || detail !== undefined ? null : plainText(children);
  const parts = text === null ? null : splitBannerText(text);
  const showDetailTip = detail !== undefined && !full && tone !== 'success';
  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      className={`flex items-start gap-2 rounded-[20px] px-4 py-2 text-sm ${TONE_CLASSES[tone]}${className ? ` ${className}` : ''}`}
    >
      <Icon tone={tone} />
      <div className="min-w-0 flex-1">
        {parts ? (
          <>
            {parts[0]}{' '}
            <span className="sr-only">{parts[1]}</span>
            <SignalTip quiet kind={TIP_KIND[tone as 'error' | 'warning' | 'info']} label="More about this">
              {parts[1]}
            </SignalTip>
          </>
        ) : showDetailTip ? (
          <>
            {children}{' '}
            <span className="sr-only">{detail}</span>
            <SignalTip quiet kind={TIP_KIND[tone as 'error' | 'warning' | 'info']} label="More about this">
              {detail}
            </SignalTip>
          </>
        ) : (
          <>
            {children}
            {detail !== undefined ? <> {detail}</> : null}
          </>
        )}
        {fieldId && fieldLabel ? (
          <>
            {' '}
            <a href={`#${fieldId}`} className="inline-flex min-h-6 items-center font-semibold underline">
              {`Go to ${fieldLabel}`}
            </a>
          </>
        ) : null}
      </div>
    </div>
  );
}
