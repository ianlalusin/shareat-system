'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useCustomerData, useSession } from '@/data/provider';
import type { MenuItem } from '@/data/types';
import type { LiveState } from './use-live';

/** T-722 rule 7: while the menu is open the phone asks for the menu's hash this often and re-reads the menu only when it changed. Sold-out changes appear within one beat. */
export const MENU_POLL_MS = 30_000;

/**
 * The joined table's menu, kept fresh. Hash and menu are requested together (hash started first), so cold loads take one round-trip and any change made mid-flight is caught by the next beat.
 * A poll is skipped while the page is hidden and made at once when it shows again. No push channel: this is the whole mechanism.
 */
export function useMenu(pollMs: number = MENU_POLL_MS): LiveState<MenuItem[]> & { reload: () => void } {
  const data = useCustomerData();
  const { session } = useSession();
  const sessionId = session?.sessionId ?? null;
  const [state, setState] = useState<LiveState<MenuItem[]>>({ value: null, error: null, loading: true });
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
    const load = async () => {
      const [h, m] = await Promise.all([data.getMenuHash(sessionId), data.getMenu(sessionId)]);
      if (!alive) return;
      if (m.ok) {
        known.current = h.ok ? h.value : null;
        setState({ value: m.value, error: null, loading: false });
      } else setState((s) => ({ value: s.value, error: m.reason, loading: false })); // keep the last good menu on screen while saying why
    };
    const beat = async () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      const h = await data.getMenuHash(sessionId);
      if (!alive || !h.ok) return;
      if (h.value !== known.current) await load();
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
