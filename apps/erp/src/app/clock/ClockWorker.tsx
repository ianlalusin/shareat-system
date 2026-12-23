'use client';

import { useEffect } from 'react';
import { refreshClockPrecache, registerClockServiceWorker } from './clock-sw';

/** T-774: registers the clock's offline worker and keeps its saved files current while the tablet is online. Draws nothing. */
export function ClockWorker() {
  useEffect(() => {
    void registerClockServiceWorker();
    const refresh = () => void refreshClockPrecache();
    const timer = setInterval(refresh, 60_000);
    window.addEventListener('online', refresh);
    return () => {
      clearInterval(timer);
      window.removeEventListener('online', refresh);
    };
  }, []);
  return null;
}
