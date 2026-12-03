/**
 * Switch - T-672 S3 (shared by the menu's Packages and Refills rows; T-674 reuses it across the ERP). A presentational on/off switch: the caller owns what a
 * flip does. 44px tap, the graphic is 24px, the words "On"/"Off" sit beside it. No hooks. When blocked, the reason is also shown as visible small text under it.
 */
export interface SwitchProps {
  readonly on: boolean;
  readonly label: string;
  readonly onToggle: () => void;
  /** Why it cannot be flipped, in words (shown under the switch and on hover). Null = it can. */
  readonly blockedBecause?: string | null;
  readonly busy?: boolean;
}

export function Switch({ on, label, onToggle, blockedBecause = null, busy = false }: SwitchProps) {
  return (
    <span className="inline-flex flex-col items-start">
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      title={blockedBecause ?? (on ? 'Switch off' : 'Switch on')}
      disabled={blockedBecause !== null || busy}
      onClick={onToggle}
      className="inline-flex min-h-11 items-center gap-2 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:cursor-not-allowed disabled:opacity-50"
    >
      <span aria-hidden="true" className={`relative inline-block h-6 w-11 rounded-full border transition-colors ${on ? 'border-success bg-success' : 'border-field-border bg-canvas'}`}>
        <span className={`absolute top-0.5 rounded-full bg-surface shadow transition-all ${on ? 'left-5' : 'left-0.5'}`} style={{ height: '1.125rem', width: '1.125rem' }} />
      </span>
      <span className="text-xs font-semibold max-sm:sr-only">{on ? 'On' : 'Off'}</span>
    </button>
    {blockedBecause !== null && (
      <span data-switch-reason className="text-xs text-muted">
        {blockedBecause}
      </span>
    )}
    </span>
  );
}
