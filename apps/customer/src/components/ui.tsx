'use client';

import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { AlertCircle, Check, Minus, Plus, Star, WifiOff } from 'lucide-react';
import { MOTION } from '@/lib/motion';

/**
 * Small shared kit: Button, Card, Stars, Strip, Stepper, Skeleton, EmptyState. T-738 S1 look (docs/reviews/customer-v2-mockups): pill buttons in the display font, 44px taps,
 * cards on cream, plain-word strips. Spacing is 8 / 16 / 32 only (T-687). Buttons are one or two words (the full name goes in title / aria-label); no arrow glyphs.
 */

type Variant = 'primary' | 'secondary' | 'outline' | 'ghost' | 'danger';

const VARIANT: Record<Variant, string> = {
  primary: 'bg-primary text-primary-foreground hover:brightness-95',
  secondary: 'border-2 border-foreground bg-card text-card-foreground hover:bg-muted',
  outline: 'border-2 border-primary bg-transparent text-primary hover:bg-primary-tint',
  ghost: 'bg-transparent text-foreground hover:bg-muted',
  danger: 'bg-destructive text-destructive-foreground hover:brightness-95',
};

const BUTTON_BASE =
  'inline-flex min-h-[44px] items-center justify-center gap-2 whitespace-nowrap rounded-full px-4 font-display text-base font-bold transition duration-150 ease-out focus:outline-none focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.97] disabled:cursor-not-allowed disabled:border-0 disabled:bg-muted disabled:text-muted-foreground disabled:active:scale-100 motion-reduce:transition-none motion-reduce:active:scale-100';

/** The class string of a Button, for a link that must look like one (a link inside a <button> is not valid HTML). */
export const buttonClass = (variant: Variant = 'primary', extra = ''): string => `${BUTTON_BASE} ${VARIANT[variant]} ${extra}`;

export function Button({ variant = 'primary', className = '', type = 'button', ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant }) {
  return <button type={type} className={buttonClass(variant, className)} {...rest} />;
}

/** A round 44px icon-only button (close, bell). Always give it an aria-label. */
export function IconButton({ className = '', type = 'button', ...rest }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type={type}
      className={`inline-flex h-11 w-11 items-center justify-center rounded-full transition duration-150 ease-out hover:bg-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-ring active:scale-95 motion-reduce:transition-none motion-reduce:active:scale-100 ${className}`}
      {...rest}
    />
  );
}

export function Card({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <section className={`rounded-2xl border border-border bg-card p-4 text-card-foreground ${className}`}>{children}</section>;
}

export function Stars({ value, onChange, disabled, big = false }: { value: number; onChange: (n: number) => void; disabled?: boolean; big?: boolean }) {
  const active = value >= 1 && value <= 5 ? value : 1;
  return (
    <div className="flex justify-center gap-2" role="radiogroup" aria-label="Rating">
      {[1, 2, 3, 4, 5].map((n) => (
        <button
          key={n}
          type="button"
          role="radio"
          aria-checked={value === n}
          tabIndex={n === active ? 0 : -1}
          aria-label={`${n} star${n === 1 ? '' : 's'}`}
          disabled={disabled}
          onClick={() => onChange(n)}
          onKeyDown={(e) => {
            if (disabled) return;
            let next: number | null = null;
            if (e.key === 'ArrowRight' || e.key === 'ArrowUp') next = Math.min(5, (value || 0) + 1);
            else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') next = Math.max(1, (value || 2) - 1);
            else if (e.key === 'Home') next = 1;
            else if (e.key === 'End') next = 5;
            if (next === null) return;
            e.preventDefault();
            onChange(next);
            const target = e.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[next - 1];
            target?.focus();
          }}
          className={`flex items-center justify-center rounded-md transition-transform duration-150 ease-out focus:outline-none focus-visible:ring-2 focus-visible:ring-ring active:scale-90 disabled:opacity-50 motion-reduce:transition-none motion-reduce:active:scale-100 ${big ? 'h-14 w-14' : 'h-12 w-12'}`}
        >
          {/* T-731: the star just tapped pops (keyed on the value so a new tap replays it); the others stay still. */}
          <Star key={n === value ? `on-${value}` : 'rest'} aria-hidden="true" className={`${big ? 'h-10 w-10' : 'h-9 w-9'} ${n <= value ? 'fill-gold text-gold' : 'text-muted-foreground'} ${n === value ? MOTION.starPop : ''}`} />
        </button>
      ))}
    </div>
  );
}

export function PageTitle({ children, hint }: { children: ReactNode; hint?: ReactNode }) {
  return (
    <div className="mb-4">
      <h1 className="font-display text-2xl font-bold leading-tight">{children}</h1>
      {hint ? <p className="mt-1 text-sm text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

type StripTone = 'off' | 'warn' | 'ok' | 'bad';
const STRIP: Record<StripTone, string> = {
  off: 'bg-foreground text-background',
  warn: 'bg-warn-tint text-warn',
  ok: 'bg-ok-tint text-ok',
  bad: 'bg-primary-tint text-destructive',
};
const STRIP_ICON = { off: WifiOff, warn: AlertCircle, ok: Check, bad: AlertCircle } as const;

/** A plain-words status strip (offline, locked, error, confirmation). `bad` is announced at once (role=alert); the rest are polite status text. */
export function Strip({ tone, children, className = '' }: { tone: StripTone; children: ReactNode; className?: string }) {
  const Icon = STRIP_ICON[tone];
  return (
    <div role={tone === 'bad' ? 'alert' : 'status'} className={`flex items-start gap-2 rounded-2xl p-4 text-sm leading-snug ${STRIP[tone]} ${className}`}>
      <Icon className="mt-px h-5 w-5 shrink-0" aria-hidden="true" />
      <div>{children}</div>
    </div>
  );
}

/** Kept for the screens S2 still owns: the same red strip as `Strip tone="bad"`. */
export function ErrorLine({ children }: { children: ReactNode }) {
  return <Strip tone="bad">{children}</Strip>;
}

/** The round minus / number / plus control. `red` fills it (an item that is in the cart). The number pops when it changes. */
export function Stepper({
  value,
  onLess,
  onMore,
  label,
  red = false,
  moreDisabled = false,
}: {
  value: number;
  onLess: () => void;
  onMore: () => void;
  label: string;
  red?: boolean;
  moreDisabled?: boolean;
}) {
  return (
    <div className={`inline-flex items-center rounded-full border-2 ${red ? 'border-primary bg-primary text-primary-foreground' : 'border-foreground bg-card text-card-foreground'}`}>
      <button type="button" aria-label={`One less ${label}`} onClick={onLess} className="flex h-11 w-11 items-center justify-center rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <Minus className="h-5 w-5" aria-hidden="true" />
      </button>
      <output key={value} aria-live="polite" className={`min-w-6 text-center font-display text-base font-bold tabular-nums motion-pop`}>
        {value}
      </output>
      <button type="button" aria-label={`One more ${label}`} onClick={onMore} disabled={moreDisabled} className="flex h-11 w-11 items-center justify-center rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50">
        <Plus className="h-5 w-5" aria-hidden="true" />
      </button>
    </div>
  );
}

/** A grey block that stands in for text or a picture while the real thing loads (no spinner). */
export function SkeletonRows({ rows = 3, label = 'Loading' }: { rows?: number; label?: string }) {
  return (
    <div role="status" aria-label={label} className="space-y-2">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex h-20 items-center gap-4 py-2">
          <div className="h-14 w-14 shrink-0 rounded-2xl bg-muted" />
          <div className="grid flex-1 gap-2">
            <div className={`h-4 rounded-xl bg-muted ${i % 2 ? 'w-1/2' : 'w-2/3'}`} />
            <div className="h-4 w-1/4 rounded-xl bg-muted" />
          </div>
        </div>
      ))}
    </div>
  );
}

/** Empty list: a round icon, one line of what it is, one line of what to do, and optionally one button. */
export function EmptyState({ icon, title, hint, children }: { icon: ReactNode; title: string; hint: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 px-4 py-8 text-center">
      <span className="flex h-16 w-16 items-center justify-center rounded-full bg-thumb text-thumb-foreground [&_svg]:h-8 [&_svg]:w-8">{icon}</span>
      <p className="font-display text-lg font-bold">{title}</p>
      <p className="max-w-[30ch] text-sm text-muted-foreground">{hint}</p>
      {children ? <div className="mt-2">{children}</div> : null}
    </div>
  );
}
