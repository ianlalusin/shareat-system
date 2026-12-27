'use client';

/**
 * T-778 WO-7a - the one poller of `/api/pos/online/list`, mounted by `PosShell` so the badge and the alert work on every tab. A new website order does not move
 * the store's state version, so the list is read on its own beat: online, visible, on the store tablet, and only where there is something to show.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createSound } from '../_kitchen/new-ticket-sound';
import { createOnlinePoller, fetchOnlineList, type ListAnswer } from './actions';
import { newToAct, ONLINE_POLL_MS, onlineShown, shouldPoll, type OnlineFacts, type OnlineOrder } from './online-state';

export interface OnlinePoll {
  orders: OnlineOrder[];
  loaded: boolean;
  error: string | null;
  /** The tab is offered. */
  shown: boolean;
  refresh: () => Promise<void>;
}

const NONE: OnlineOrder[] = [];

export function useOnlinePoll(input: { facts: OnlineFacts | undefined; paired: boolean; online: boolean; offlineActor: boolean; recordSale: boolean }): OnlinePoll {
  const [state, setState] = useState<{ orders: OnlineOrder[]; loaded: boolean; error: string | null }>({ orders: NONE, loaded: false, error: null });
  const shown = input.recordSale && onlineShown(input.facts, state);
  const live = shouldPoll({ ...input, shown });
  const liveRef = useRef(live);
  liveRef.current = live;
  const sound = useMemo(() => createSound(), []);
  const seen = useRef<Set<string> | null>(null);

  const poller = useMemo(
    () =>
      createOnlinePoller({
        list: () => fetchOnlineList(),
        canRun: () => liveRef.current && document.visibilityState === 'visible',
        apply: (a: ListAnswer) => {
          if (!a.ok) return setState((s) => ({ ...s, error: a.error }));
          if (newToAct(seen.current, a.orders).length > 0) sound.beep();
          seen.current = new Set([...(seen.current ?? []), ...a.orders.filter((o) => o.status === 'placed' || o.status === 'awaiting_payment').map((o) => o.orderId)]);
          setState({ orders: a.orders, loaded: true, error: null });
        },
      }),
    [sound],
  );

  // A browser lets sound start only after a tap.
  useEffect(() => {
    if (!live) return;
    void sound.turnOn();
    const tap = () => void sound.turnOn();
    document.addEventListener('pointerdown', tap);
    return () => document.removeEventListener('pointerdown', tap);
  }, [live, sound]);

  useEffect(() => {
    if (!live) return;
    void poller.poll();
    const t = setInterval(() => void poller.poll(), ONLINE_POLL_MS);
    const onVisible = () => void poller.poll();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(t);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [live, poller]);

  const refresh = useCallback(() => poller.poll(), [poller]);
  return { ...state, orders: input.recordSale ? state.orders : NONE, shown, refresh };
}
