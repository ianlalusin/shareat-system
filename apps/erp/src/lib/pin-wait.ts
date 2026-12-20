import { useEffect, useState } from 'react';

/**
 * T-761 (C3): the short wait after a wrong Employee ID + PIN. The SERVER enforces it (a try inside it is refused unchecked); this only shows it: the keypad (clock) or the sign-in form (till) is
 * disabled and says how long is left. The number changes once a second; nothing animates, so reduced motion needs no special case.
 */
export const PIN_WAIT_TICK_MS = 250;

/** Whole seconds left until `until` (a Date.now() value), 0 when there is none or it has passed. Re-renders as the seconds change. */
export function useWaitSeconds(until: number | null): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (until === null) return undefined;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), PIN_WAIT_TICK_MS);
    return () => clearInterval(id);
  }, [until]);
  return until === null ? 0 : Math.max(0, Math.ceil((until - now) / 1000));
}

/** The words under a disabled pad or form. */
export const waitLabel = (seconds: number): string => `Try again in ${seconds} s`;

/** `until` for a wait that starts now. */
export const waitFromNow = (seconds: number, now: number = Date.now()): number => now + seconds * 1000;
