'use client';
/**
 * TooltipLayer — T-448 (Ian: "on hover display button name"). ONE listener for the whole app: any element with
 * `data-tip` shows that text in a small dark bubble on hover or keyboard focus. Drawn `position: fixed` at the
 * document level, so a table's scroll box or a dialog's overflow never clips it (a CSS ::after tip would be).
 * Mounted once in the root layout; buttons stay hook-free server components.
 * T-767 S1: a tablet has no hover, so a 500 ms touch long-press on a data-tip element shows the same tip (mouse and pen are unchanged);
 * the click that follows that press is swallowed once, and a tap elsewhere hides the tip.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { centredLeft } from './clamp-pop';

interface Tip {
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly below: boolean;
  /** An open modal <dialog> sits in the browser's top layer, above any z-index: the tip is drawn inside it. */
  readonly host: Element;
}

function tipFor(el: Element | null): HTMLElement | null {
  return el instanceof Element ? (el.closest('[data-tip]') as HTMLElement | null) : null;
}

export function TooltipLayer() {
  const [tip, setTip] = useState<Tip | null>(null);
  const bubble = useRef<HTMLDivElement>(null);

  // Centre on the trigger, then keep the bubble inside the screen (8px margin, both edges). Runs again on every show(), so a scroll re-clamps.
  useLayoutEffect(() => {
    const el = bubble.current;
    if (tip && el) el.style.left = `${centredLeft(tip.x, el.getBoundingClientRect().width, window.innerWidth)}px`;
  }, [tip]);

  useEffect(() => {
    let current: HTMLElement | null = null;
    const show = (el: HTMLElement) => {
      const text = el.getAttribute('data-tip');
      if (!text) return;
      current = el;
      const r = el.getBoundingClientRect();
      const below = r.top < 44;
      setTip({ text, x: r.left + r.width / 2, y: below ? r.bottom + 8 : r.top - 8, below, host: el.closest('dialog[open]') ?? document.body });
    };
    const hide = () => {
      current = null;
      setTip(null);
    };
    // The browser scrolls a keyboard-focused control into view right after focusin; keep that tip, re-measured. Any other scroll hides.
    const onScroll = () => {
      if (current && current === document.activeElement && current.matches(':focus-visible')) show(current);
      else hide();
    };
    const over = (e: Event) => {
      const el = tipFor(e.target as Element);
      if (el && el !== current) show(el);
      else if (!el && current) hide();
    };
    const focus = (e: Event) => {
      const el = tipFor(e.target as Element);
      if (el && (el as HTMLElement).matches(':focus-visible')) show(el);
    };
    let hold: ReturnType<typeof setTimeout> | undefined;
    let start = { x: 0, y: 0 };
    let eatClick: ((e: Event) => void) | null = null;
    const stopHold = () => clearTimeout(hold);
    const down = (e: PointerEvent) => {
      stopHold();
      if (eatClick) document.removeEventListener('click', eatClick, true);
      eatClick = null;
      hide();
      const el = e.pointerType === 'touch' ? tipFor(e.target as Element) : null;
      if (!el) return;
      start = { x: e.clientX, y: e.clientY };
      hold = setTimeout(() => {
        show(el);
        const eat = (c: Event) => {
          c.preventDefault();
          c.stopPropagation();
          eatClick = null;
        };
        eatClick = eat;
        document.addEventListener('click', eat, { capture: true, once: true });
      }, 500);
    };
    const move = (e: PointerEvent) => {
      if (hold && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 10) stopHold();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') hide();
    };
    // An icon-only button that is disabled stays focusable (Button sets data-soft-disabled); no click on it ever acts.
    const refuse = (e: Event) => {
      if (e.target instanceof Element && e.target.closest('button[data-soft-disabled]')) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    document.addEventListener('click', refuse, true);
    document.addEventListener('pointerover', over);
    document.addEventListener('focusin', focus);
    document.addEventListener('focusout', hide);
    document.addEventListener('pointerdown', down);
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', stopHold);
    document.addEventListener('pointercancel', stopHold);
    document.addEventListener('scroll', onScroll, true);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('click', refuse, true);
      document.removeEventListener('pointerover', over);
      document.removeEventListener('focusin', focus);
      document.removeEventListener('focusout', hide);
      stopHold();
      document.removeEventListener('pointerdown', down);
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', stopHold);
      document.removeEventListener('pointercancel', stopHold);
      document.removeEventListener('scroll', onScroll, true);
      document.removeEventListener('keydown', key);
    };
  }, []);

  if (!tip) return null;
  // aria-hidden: the button already carries the same words as its accessible name.
  return createPortal(
    <div
      ref={bubble}
      aria-hidden="true"
      className="erp-tip pointer-events-none fixed z-[2147483647] w-max max-w-[calc(100vw-16px)] rounded-full bg-ink px-2 py-1 text-xs font-medium text-canvas shadow-lg"
      style={{ left: 0, top: tip.y, transform: `translateY(${tip.below ? '0' : '-100%'})` }}
    >
      {tip.text}
    </div>,
    tip.host,
  );
}
