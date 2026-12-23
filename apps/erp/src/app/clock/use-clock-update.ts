'use client';

import { useEffect, useRef } from 'react';
import { indexedDbQueueStore } from '../../lib/terminal/face/queue';
import { activateClockUpdate, tryClockUpdate } from './clock-sw';

/** Long enough that nobody is half way through an ID, a PIN or the camera step. */
const QUIET_MS = 60_000;

/** T-774: lets a held update in only when nothing waits to send, the tablet is online, and nobody is using it. */
export function useClockUpdate(state: { pendingPunches: number | null; online: boolean; busy: boolean }): void {
  const latest = useRef(state);
  latest.current = state;
  useEffect(() => {
    let touched = Date.now();
    const touch = () => {
      touched = Date.now();
    };
    window.addEventListener('pointerdown', touch, true);
    window.addEventListener('keydown', touch, true);
    const timer = setInterval(() => {
      const s = latest.current;
      void tryClockUpdate(
        { pendingPunches: s.pendingPunches, online: s.online, idle: !s.busy && Date.now() - touched >= QUIET_MS },
        { facePhotos: async () => (await indexedDbQueueStore.list()).length, activate: activateClockUpdate },
      );
    }, 10_000);
    return () => {
      clearInterval(timer);
      window.removeEventListener('pointerdown', touch, true);
      window.removeEventListener('keydown', touch, true);
    };
  }, []);
}
