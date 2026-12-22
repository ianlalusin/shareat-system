'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useCustomerData, useSession } from '@/data/provider';
import type { MenuItem } from '@/data/types';
import type { LiveState } from './use-live';

/** T-722 rule 7: while the menu is open the phone asks for the menu's hash this often and re-reads the menu only when it changed. Sold-out changes appear within one beat. */
export const MENU_POLL_MS = 30_000;

/**
 * The joined table's menu, kept fresh. Cold load uses `getMenuWithHash` (one round-trip carrying the atomic hash of that snapshot) and falls back to hash-before-menu for doubles that only
 * implement `getMenu`/`getMenuHash`, so a change made between reads is caught by the next beat. `inFlight` stops overlapping polls.
 * A poll is skipped while the page is hidden and made at once when it shows again. No push channel: this is the whole mechanism.
 */
export function useMenu(pollMs: number = MENU_POLL_MS): LiveState<MenuItem[]> & { packageName: string | null; reload: () => void } {
  const data = useCustomerData();
  const { session } = useSession();
  const sessionId = session?.sessionId ?? null;
  const [state, setState] = useState<LiveState<MenuItem[]> & { packageName: string | null }>({ value: null, error: null, loading: true, packageName: null });
  const known = useRef<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  /** T-738: the Retry button on the error strip. Shows the skeleton again while it asks. */
  const reload = useCallback(() => {
    setState((s) => ({ ...s, error: null, loading: s.value === null }));
    setAttempt((n) => n + 1);
  }, []);

  useEffect(() => {
    if (!sessionId) return;
    let alive = true;
    let inFlight = false;
    const fetchMenu = async () => {
      if (data.getMenuWithHash) {
        const m = await data.getMenuWithHash(sessionId);
        if (!alive) return;
        if (m.ok) {
          known.current = m.value.hash;
          setState({ value: m.value.items, error: null, loading: false, packageName: m.value.packageName ?? null });
        } else setState((s) => ({ value: s.value, error: m.reason, loading: false, packageName: s.packageName })); // keep the last good menu on screen while saying why
        return;
      }
      const h = await data.getMenuHash(sessionId);
      const m = await data.getMenu(sessionId);
      if (!alive) return;
      if (m.ok) {
        known.current = h.ok ? h.value : null;
        setState({ value: m.value, error: null, loading: false, packageName: null });
      } else setState((s) => ({ value: s.value, error: m.reason, loading: false, packageName: s.packageName })); // keep the last good menu on screen while saying why
    };
    const load = async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        await fetchMenu();
      } finally {
        inFlight = false;
      }
    };
    const beat = async () => {
      if (inFlight || (typeof document !== 'undefined' && document.hidden)) return;
      inFlight = true;
      try {
        const h = await data.getMenuHash(sessionId);
        if (!alive || !h.ok) return;
        if (h.value !== known.current) await fetchMenu();
      } finally {
        inFlight = false;
      }
    };
    void load();
    const timer = setInterval(() => void beat(), pollMs);
    const onShow = () => void beat();
    document.addEventListener('visibilitychange', onShow);
    return () => {
      alive = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onShow);
    };
  }, [data, sessionId, pollMs, attempt]);

  return { ...state, reload };
}
