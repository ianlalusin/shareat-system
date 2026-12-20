'use client';
/**
 * SignalTip - T-767 S1, the generalised HelpTip (T-448). Ian, 2026-10-22: "long description text can be hidden and put into a small (?)
 * that when hovered over or clicked will display". A toggletip: hover or focus previews it, a click pins it, Esc or a click elsewhere
 * closes it. The text is always in the DOM (hidden), and the button points at it with aria-describedby, so a screen reader hears it
 * without opening anything. `kind` picks the icon (default 'help'); HelpTip is `SignalTip kind="help"`.
 */
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { SIGNAL_NAMES, SignalIcon, type SignalKind } from './SignalIcon';

export interface SignalTipProps {
  readonly kind?: SignalKind;
  readonly children: ReactNode;
  /** What the tip is about, for the button's name: "Help: Coverage months". */
  readonly label?: string;
}

export function SignalTip({ kind = 'help', children, label }: SignalTipProps) {
  const id = useId();
  const [pinned, setPinned] = useState(false);
  const [hover, setHover] = useState(false);
  const wrap = useRef<HTMLSpanElement>(null);
  const shown = pinned || hover;

  useEffect(() => {
    if (!pinned) return;
    const away = (e: Event) => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) setPinned(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPinned(false);
    };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', esc);
    };
  }, [pinned]);

  return (
    <span
      ref={wrap}
      className="erp-help-tip-wrap ml-1"
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
    >
      <button
        type="button"
        // T-568: a help tip is not a row control. Without this the phone-card annotator sees a
        // button in <th> and renders the whole header row as a card.
        data-card-ignore=""
        // 24px hit area (the census floor), the 20px signal icon drawn inside it; globals.css reaches 44px with an invisible ring.
        className="erp-help-tip -my-1 inline-flex h-6 w-6 items-center justify-center rounded-full leading-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink"
        aria-label={label ? `${SIGNAL_NAMES[kind]}: ${label}` : SIGNAL_NAMES[kind]}
        aria-expanded={shown}
        aria-describedby={id}
        onClick={(e) => {
          // Inside a <label>, a click would also focus/toggle the control; keep it on the tip.
          e.preventDefault();
          e.stopPropagation();
          setPinned((p) => !p);
        }}
        onFocus={() => setHover(true)}
        onBlur={() => setHover(false)}
      >
        <SignalIcon kind={kind} size={20} />
      </button>
      <span id={id} role="tooltip" className="erp-help-tip-pop" hidden={!shown}>
        {children}
      </span>
    </span>
  );
}
