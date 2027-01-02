'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { newUuid } from '@/lib/ids';
import * as cartOps from '@/lib/cart';
import type { Cart, Pick } from '@/lib/cart';
import type { CustomerData } from './customer-data';
import { customerSource } from './customer-source';
import { createFixtureCustomerData } from './fixture-data';
import { createHttpCustomerData } from './http-customer-data';
import { DEMO_STORES, DEMO_TABLES } from './fixtures';
import type { FinishedVisit, OrderEvent, TableSession } from './types';

/**
 * Holds the one CustomerData, this browser's deviceId, the joined table session and the cart. Screens reach data only
 * through the hooks below; no screen imports the fixture. Session and device id are read in useEffect (never while
 * rendering) so the pre-rendered HTML always matches the first browser render. Storage is wrapped in try/catch
 * because private windows and some webviews refuse it. Money is never stored here: the session holds text only.
 */

const SESSION_KEY = 'shareat.customer.session';
const FINISHED_KEY = 'shareat.customer.finished';
const DEVICE_KEY = 'shareat.customer.device';
const FINISHED_TTL_MS = 24 * 60 * 60 * 1000;

export interface DemoControls {
  advanceOrder(orderId: string): Promise<void>;
  /** Sample tables so a tester can walk in without a printed PIN. */
  tables: { label: string; storeName: string; pin: string; qrToken: string }[];
}

export interface Notice {
  id: number;
  text: string;
}

interface Ctx {
  data: CustomerData;
  demo: DemoControls | null;
  deviceId: string | null;
  /** True once the browser storage has been read. Before that, screens show a loading line, not "Join a table first". */
  ready: boolean;
  session: TableSession | null;
  setSession(session: TableSession | null): void;
  /** T-813: set when a table returns 410, kept up to 24h so Thank you + Rate us show. */
  finished: FinishedVisit | null;
  markFinishedRated(): void;
  clearFinished(): void;
  cart: Cart;
  addToCart(itemId: string, pick?: Pick): void;
  setCartQty(itemId: string, qty: number, pick?: Pick): void;
  removeFromCart(itemId: string, pick?: Pick): void;
  clearCart(): void;
  notice: Notice | null;
  dismissNotice(): void;
  /** T-738 rule 6: the clock time until which the server said a refill must wait, or null. Set from the refusal's `retryAfterMs`; never a number written here, never parsed from a sentence. */
  refillWaitUntil: number | null;
}

const CustomerContext = createContext<Ctx | null>(null);

function readStorage(kind: 'local' | 'session', key: string): string | null {
  try {
    const store = kind === 'local' ? window.localStorage : window.sessionStorage;
    return store.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(kind: 'local' | 'session', key: string, value: string | null): void {
  try {
    const store = kind === 'local' ? window.localStorage : window.sessionStorage;
    if (value === null) store.removeItem(key);
    else store.setItem(key, value);
  } catch {
    /* storage unavailable: the visit simply is not remembered after a reload */
  }
}

function parseSession(raw: string | null): TableSession | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<TableSession> | null;
    if (
      v &&
      typeof v.sessionId === 'string' &&
      typeof v.participantId === 'string' &&
      typeof v.tableLabel === 'string' &&
      v.store &&
      typeof v.store.id === 'string' &&
      typeof v.store.name === 'string'
    ) {
      return v as TableSession;
    }
  } catch {
    /* fall through */
  }
  return null;
}

function parseFinished(raw: string | null): FinishedVisit | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<FinishedVisit> | null;
    if (
      v &&
      typeof v.sessionId === 'string' &&
      typeof v.participantId === 'string' &&
      typeof v.storeName === 'string' &&
      typeof v.tableLabel === 'string' &&
      typeof v.closedAt === 'number' &&
      Number.isFinite(v.closedAt)
    ) {
      return v as FinishedVisit;
    }
  } catch {
    /* fall through */
  }
  return null;
}

const STATUS_TEXT: Record<OrderEvent['status'], string> = {
  waiting: 'Your order was sent. Staff will confirm it shortly.',
  confirmed: 'Your order was confirmed.',
  declined: 'An order was declined by the store.',
  expired: 'An order was not confirmed in time. Please ask your server.',
  preparing: 'Your order is being prepared.',
  partly_served: 'Part of your order is on its way to the table.',
  served: 'Your order has been served. Enjoy!',
  cancelled: 'An order was cancelled by the store.',
};

export function CustomerProvider({ children, data: injected }: { children: ReactNode; data?: CustomerData }) {
  // One fixture per page load. The fixture is held in a ref so React strict mode never builds two.
  const fixtureRef = useRef<ReturnType<typeof createFixtureCustomerData> | null>(null);
  // T-721: production never builds the fixture; the real layer answers "Not available yet" for what C2/C3 have not built.
  const useFixture = !injected && customerSource() === 'fixture';
  if (useFixture && !fixtureRef.current) fixtureRef.current = createFixtureCustomerData({ refillCooldownMs: 60_000, sampleBanner: true }); // the sample store paces refills so the countdown can be seen
  const httpRef = useRef<CustomerData | null>(null);
  if (!injected && !useFixture && !httpRef.current) httpRef.current = createHttpCustomerData(process.env.NEXT_PUBLIC_DINER_BASE ?? '');
  const source: CustomerData = injected ?? (useFixture ? fixtureRef.current! : httpRef.current!); // safe: each ref is filled by the line above whenever it is chosen

  const [deviceId, setDeviceId] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [session, setSessionState] = useState<TableSession | null>(null);
  const [finished, setFinishedState] = useState<FinishedVisit | null>(null);
  const [cart, setCart] = useState<Cart>(cartOps.emptyCart);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [refillWaitUntil, setRefillWaitUntil] = useState<number | null>(null);
  const noticeSeq = useRef(0);
  const sessionRef = useRef<TableSession | null>(null);
  sessionRef.current = session;

  const setFinished = useCallback((next: FinishedVisit | null) => {
    setFinishedState(next);
    writeStorage('session', FINISHED_KEY, next ? JSON.stringify(next) : null);
  }, []);

  const clearFinished = useCallback(() => setFinished(null), [setFinished]);

  const markFinishedRated = useCallback(() => {
    setFinishedState((prev) => {
      if (!prev) return null;
      const next = { ...prev, rated: true };
      writeStorage('session', FINISHED_KEY, JSON.stringify(next));
      return next;
    });
  }, []);

  const endVisit = useCallback((s: TableSession) => {
    const visit: FinishedVisit = {
      sessionId: s.sessionId,
      participantId: s.participantId,
      storeName: s.store.name,
      tableLabel: s.tableLabel,
      closedAt: Date.now(),
    };
    setSessionState(null);
    writeStorage('session', SESSION_KEY, null);
    setCart(cartOps.emptyCart());
    setFinished(visit);
  }, [setFinished]);

  const setSession = useCallback((next: TableSession | null) => {
    setSessionState(next);
    writeStorage('session', SESSION_KEY, next ? JSON.stringify(next) : null);
    if (next) setFinished(null);
    else setCart(cartOps.emptyCart());
  }, [setFinished]);

  // Read browser storage after the first render. Drop a finished visit older than 24h.
  // DEF-1124 / T-813: only HTTP 410 (ended: true) ends a stored session; a weak signal keeps it.
  useEffect(() => {
    let id = readStorage('local', DEVICE_KEY);
    if (!id) {
      id = `dev-${newUuid()}`;
      writeStorage('local', DEVICE_KEY, id);
    }
    setDeviceId(id);

    const storedFinished = parseFinished(readStorage('session', FINISHED_KEY));
    if (storedFinished) {
      if (Date.now() - storedFinished.closedAt > FINISHED_TTL_MS) {
        writeStorage('session', FINISHED_KEY, null);
      } else {
        setFinishedState(storedFinished);
      }
    }

    const stored = parseSession(readStorage('session', SESSION_KEY));
    if (!stored) {
      setReady(true);
      return;
    }
    setSessionState(stored);
    let cancelled = false;
    void source.getMenu(stored.sessionId).then((r) => {
      if (cancelled) return;
      if (!r.ok && r.ended) {
        endVisit(stored);
      }
      setReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, [source, endVisit]);

  // The newest status change pushed for this table shows in the notice strip. An event with no order is only the 5-second "read again" tick, not news.
  const sessionId = session?.sessionId ?? null;
  useEffect(() => {
    if (!sessionId) return;
    return source.subscribe(sessionId, (event) => {
      if (!event.orderId) return;
      noticeSeq.current += 1;
      setNotice({ id: noticeSeq.current, text: STATUS_TEXT[event.status] });
    });
  }, [source, sessionId]);

  // If a session-scoped call fails with 410 (ended: true), finish the visit. Weak signals keep the session and cart (DEF-1124 / T-813).
  const data = useMemo<CustomerData>(() => {
    const guard = async <T extends { ok: boolean; ended?: true }>(id: string, run: () => Promise<T>): Promise<T> => {
      const result = await run();
      if (!result.ok) {
        if (result.ended) {
          const cur = sessionRef.current;
          if (cur && cur.sessionId === id) endVisit(cur);
          else {
            writeStorage('session', SESSION_KEY, null);
            setSessionState(null);
            setCart(cartOps.emptyCart());
          }
          return result;
        }
        const probe = await source.getMenu(id);
        if (!probe.ok && probe.ended) {
          const cur = sessionRef.current;
          if (cur && cur.sessionId === id) endVisit(cur);
        }
      }
      return result;
    };
    return {
      joinByPin: (pin, device) => source.joinByPin(pin, device),
      joinByQr: (token, device) => source.joinByQr(token, device),
      getMenu: (id) => guard(id, () => source.getMenu(id)),
      ...(source.getMenuWithHash ? { getMenuWithHash: (id: string) => guard(id, () => source.getMenuWithHash!(id)) } : {}),
      getMenuHash: (id) => guard(id, () => source.getMenuHash(id)),
      getBanners: (id) => source.getBanners(id), // unguarded on purpose: a banner that cannot load must never drop the table session
      placeOrder: async (id, lines, rid, kind) => {
        const r = await guard(id, () => source.placeOrder(id, lines, rid, kind)); // T-738: the kind used to be dropped here, so a refill went as an add-on
        if (kind === 'refill') setRefillWaitUntil(!r.ok && r.retryAfterMs !== undefined ? Date.now() + r.retryAfterMs : null); // the server's exact wait; any other answer clears it
        return r;
      },
      getOrders: (id) => guard(id, () => source.getOrders(id)),
      getBill: (id) => guard(id, () => source.getBill(id)),
      getServiceState: (id) => guard(id, () => source.getServiceState(id)),
      callStaff: (id, rid, reason) => guard(id, () => source.callStaff(id, rid, reason)),
      requestGriller: (id, rid) => guard(id, () => source.requestGriller(id, rid)),
      requestBill: (id, rid) => guard(id, () => source.requestBill(id, rid)),
      cancelBillRequest: (id, rid) => guard(id, () => source.cancelBillRequest(id, rid)),
      // Unguarded on purpose (like banners): a feedback that cannot be sent must never drop the table session.
      submitFeedback: (id, pid, rating, text, name) => source.submitFeedback(id, pid, rating, text, name),
      getFeedbackState: (id, pid) => source.getFeedbackState(id, pid),
      requestSignUpCode: (phone) => source.requestSignUpCode(phone),
      signUp: (input) => source.signUp(input),
      signIn: (phone, password) => source.signIn(phone, password),
      subscribe: (id, listener) => source.subscribe(id, listener),
    };
  }, [source, endVisit]);

  const demo = useMemo<DemoControls | null>(() => {
    const f = fixtureRef.current;
    if (injected || !f) return null;
    return {
      advanceOrder: (orderId) => f.advanceOrderForDemo(orderId),
      tables: DEMO_TABLES.map((t) => ({
        label: t.label,
        storeName: DEMO_STORES.find((st) => st.id === t.storeId)?.name ?? '',
        pin: t.pin,
        qrToken: t.qrToken,
      })),
    };
  }, [injected]);

  const value = useMemo<Ctx>(
    () => ({
      data,
      demo,
      deviceId,
      ready,
      session,
      setSession,
      finished,
      markFinishedRated,
      clearFinished,
      cart,
      addToCart: (itemId, pick) => setCart((c) => cartOps.addItem(c, itemId, pick)),
      setCartQty: (itemId, qty, pick) => setCart((c) => cartOps.setQty(c, itemId, qty, pick)),
      removeFromCart: (itemId, pick) => setCart((c) => cartOps.removeItem(c, itemId, pick)),
      clearCart: () => setCart(cartOps.emptyCart()),
      notice,
      dismissNotice: () => setNotice(null),
      refillWaitUntil,
    }),
    [data, demo, deviceId, ready, session, setSession, finished, markFinishedRated, clearFinished, cart, notice, refillWaitUntil],
  );

  return <CustomerContext.Provider value={value}>{children}</CustomerContext.Provider>;
}

function useCtx(): Ctx {
  const ctx = useContext(CustomerContext);
  if (!ctx) throw new Error('CustomerProvider is missing above this screen.');
  return ctx;
}

export function useCustomerData(): CustomerData {
  return useCtx().data;
}

/** Non-null only when the data source is the sample fixture, so the demo buttons vanish with the real server. */
export function useDemoControls(): DemoControls | null {
  return useCtx().demo;
}

export function useSession() {
  const { session, setSession, finished, markFinishedRated, clearFinished, deviceId, ready } = useCtx();
  return { session, setSession, finished, markFinishedRated, clearFinished, deviceId, ready };
}

export function useCart() {
  const { cart, addToCart, setCartQty, removeFromCart, clearCart } = useCtx();
  return { cart, addToCart, setCartQty, removeFromCart, clearCart };
}

export function useNotice() {
  const { notice, dismissNotice } = useCtx();
  return { notice, dismissNotice };
}

/** T-738 rule 6: when the server said the next refill may be asked (a clock time), or null. Pair with useCountdown. */
export function useRefillWaitUntil(): number | null {
  return useCtx().refillWaitUntil;
}
