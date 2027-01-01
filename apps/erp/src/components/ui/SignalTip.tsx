'use client';
/**
 * SignalTip - T-767 S1, the generalised HelpTip (T-448). Ian, 2026-10-22: "long description text can be hidden and put into a small (?)
 * that when hovered over or clicked will display". A toggletip: hover or focus previews it, a click pins it, Esc or a click elsewhere
 * closes it. The text is always in the DOM (hidden), and the button points at it with aria-describedby, so a screen reader hears it
 * without opening anything. The text is `position: fixed` and kept inside the screen (clamp-pop.ts). `kind` picks the icon (default 'help'); HelpTip is `SignalTip kind="help"`.
 */
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useClampedPop } from './clamp-pop';
import { SIGNAL_NAMES, SignalIcon, type SignalKind } from './SignalIcon';

export interface SignalTipProps {
  readonly kind?: SignalKind;
  readonly children: ReactNode;
  /** What the tip is about, for the button's name: "Help: Coverage months". */
  readonly label?: string;
  /** The same words are already read out elsewhere (Banner's sr-only copy): keep this copy out of the screen-reader tree so they are heard once. */
  readonly quiet?: boolean;
}

export function SignalTip({ kind = 'help', children, label, quiet }: SignalTipProps) {
  const id = useId();
  const [pinned, setPinned] = useState(false);
  const [hover, setHover] = useState(false);
  const wrap = useRef<HTMLSpanElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLSpanElement>(null);
  const shown = pinned || hover;
  useClampedPop(shown, btn, pop);

  useEffect(() => {
    if (!shown) return;
    const away = (e: Event) => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) setPinned(false);
    };
    // Esc closes a tip however it was opened (pinned, hover or keyboard focus); inside a dialog it closes the tip first.
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      setPinned(false);
      setHover(false);
    };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', esc);
    };
  }, [shown]);

  return (
    <span
      ref={wrap}
      className="erp-help-tip-wrap ml-1"
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
    >
      <button
        ref={btn}
        type="button"
        // T-568: a help tip is not a row control. Without this the phone-card annotator sees a
        // button in <th> and renders the whole header row as a card.
        data-card-ignore=""
        // 24px hit area (the census floor), the 20px signal icon drawn inside it; globals.css reaches 44px with an invisible ring.
        className="erp-help-tip -my-1 inline-flex h-6 w-6 items-center justify-center rounded-full leading-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink"
        aria-label={label ? `${SIGNAL_NAMES[kind]}: ${label}` : SIGNAL_NAMES[kind]}
        aria-expanded={shown}
        aria-describedby={quiet ? undefined : id}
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
      <span
        ref={pop}
        id={id}
        role="tooltip"
        aria-hidden={quiet ? true : undefined}
        className="erp-help-tip-pop"
        hidden={!shown}
        // WO-36: inside a <summary> or a <label>, a click on the open text would fold the card or jump to the field. Stop that default;
        // a link inside the text still works.
        onClick={(e) => {
          if (!(e.target as HTMLElement).closest('a')) e.preventDefault();
        }}
      >
        {children}
      </span>
    </span>
  );
}
