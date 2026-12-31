/**
 * Switch - T-709 (Ian 2026-12-13): EVERY on/off in the app is this switch, red when on, gray when off. T-672 S3 (shared by the menu's Packages and Refills rows; T-674 reuses it across the ERP). A presentational on/off switch: the caller owns what a
 * flip does. 44px tap, the graphic is 24px, the words "On"/"Off" sit beside it. No hooks here (ui-token-discipline guard 10): the pending read lives in feedback/PendingFieldset (a disabled fieldset around the button), so a switch inside a server `<form action>` is disabled while its action runs (T-663 R9). When blocked, the reason is also shown as visible small text under it.
 */
import { PendingFieldset } from '@/components/feedback/PendingFieldset';

export interface SwitchProps {
  readonly on: boolean;
  readonly label: string;
  /** Omit it inside a server `<form action>`: the button then submits the form (the action reads the saved state and flips it). */
  readonly onToggle?: () => void;
  /** Why it cannot be flipped, in words (shown under the switch and on hover). Null = it can. */
  readonly blockedBecause?: string | null;
  readonly busy?: boolean;
  /** A hover tip in place of "Switch on" / "Switch off", for what flipping does that is not obvious. */
  readonly tip?: string | null;
  /** The button's id, for a link or a focus target that points at this switch. */
  readonly id?: string;
}

/** The drawn switch (track and knob): red when on, gray when off, white knob. Decoration only: the button around it carries role=switch and the name. */
export function SwitchTrack({ on }: { readonly on: boolean }) {
  return (
    <span aria-hidden="true" className={`relative inline-block h-6 w-11 shrink-0 rounded-full border transition-colors ${on ? 'border-brand bg-brand' : 'border-ink/40 bg-ink/40'}`}>
      <span className={`absolute top-0.5 rounded-full bg-white shadow transition-all ${on ? 'left-5' : 'left-0.5'}`} style={{ height: '1.125rem', width: '1.125rem' }} />
    </span>
  );
}

export function Switch({ on, label, onToggle, blockedBecause = null, busy = false, id, tip = null }: SwitchProps) {
  return (
    <span className="inline-flex flex-col items-start">
    <PendingFieldset>
    <button
      id={id}
      type={onToggle ? 'button' : 'submit'}
      role="switch"
      aria-checked={on}
      aria-label={label}
      title={blockedBecause ?? tip ?? (on ? 'Switch off' : 'Switch on')}
      disabled={blockedBecause !== null || busy}
      onClick={onToggle}
      className="inline-flex min-h-11 items-center gap-2 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:cursor-not-allowed disabled:opacity-50"
    >
      <SwitchTrack on={on} />
      <span className="text-xs font-semibold max-sm:sr-only">{on ? 'On' : 'Off'}</span>
    </button>
    </PendingFieldset>
    {blockedBecause !== null && (
      <span data-switch-reason className="text-xs text-muted">
        {blockedBecause}
      </span>
    )}
    </span>
  );
}
