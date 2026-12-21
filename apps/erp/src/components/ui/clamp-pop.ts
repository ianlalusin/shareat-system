/**
 * clamp-pop - T-767 render fix. One placement rule for a pop that hangs off a small trigger (SignalTip's text, SignalCount's list):
 * below the trigger, left edges together, then pushed back inside the viewport (8px margin) and flipped above when it would run off
 * the bottom. `useClampedPop` writes the result onto a `position: fixed` pop while it is open and re-measures on resize and scroll.
 */
import { useEffect, useLayoutEffect, type RefObject } from 'react';

export interface Box {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

export const POP_MARGIN = 8;
const GAP = 6;

/** Where the pop's top-left goes (viewport pixels). `above` is true when it was flipped over the trigger. */
export function placePop(trigger: Box, pop: { readonly width: number; readonly height: number }, viewport: { readonly width: number; readonly height: number }, margin = POP_MARGIN) {
  const maxLeft = Math.max(margin, viewport.width - margin - pop.width);
  const left = Math.min(Math.max(trigger.left - margin, margin), maxLeft);
  const below = trigger.bottom + GAP;
  const above = below + pop.height > viewport.height - margin && trigger.top - GAP - pop.height >= margin;
  const top = above ? trigger.top - GAP - pop.height : Math.max(margin, Math.min(below, viewport.height - margin - pop.height));
  return { left, top, above };
}

/** Left edge for a pop centred on viewport x `centre`, pushed back inside the viewport (reuses placePop's clamp: its left is trigger.left - margin). */
export function centredLeft(centre: number, width: number, viewportWidth: number, margin = POP_MARGIN): number {
  return placePop({ left: centre - width / 2 + margin, top: 0, right: 0, bottom: 0 }, { width, height: 0 }, { width: viewportWidth, height: Number.MAX_SAFE_INTEGER }, margin).left;
}

const useIsomorphicLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

/** While `open`, keep the `position: fixed` pop inside the viewport next to the trigger. */
export function useClampedPop(open: boolean, trigger: RefObject<HTMLElement | null>, pop: RefObject<HTMLElement | null>): void {
  useIsomorphicLayoutEffect(() => {
    if (!open) return;
    const place = (): void => {
      const t = trigger.current;
      const p = pop.current;
      if (!t || !p) return;
      const at = placePop(t.getBoundingClientRect(), p.getBoundingClientRect(), { width: window.innerWidth, height: window.innerHeight });
      p.style.left = `${at.left}px`;
      p.style.top = `${at.top}px`;
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open, trigger, pop]);
}
