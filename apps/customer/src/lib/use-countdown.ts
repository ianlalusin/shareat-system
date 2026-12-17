'use client';

import { useEffect, useState } from 'react';
import { remainingMs } from './refill-wait';

/** Milliseconds left until `until`, re-read once a second while there is time left. Reads the clock after mount, so the pre-rendered HTML and the first browser render match. */
export function useCountdown(until: number | null): number {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    if (until === null) return;
    setNow(Date.now());
    const timer = setInterval(() => {
      const t = Date.now();
      setNow(t);
      if (t >= until) clearInterval(timer);
    }, 1000);
    return () => clearInterval(timer);
  }, [until]);
  return now === null ? 0 : remainingMs(until, now);
}
