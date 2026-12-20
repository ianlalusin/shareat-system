import 'server-only';
import { DINER_WRONG_TRIES_GLOBAL, DINER_WRONG_TRIES_PER_CODE, DINER_WRONG_TRIES_PER_IP, DINER_WRONG_TRIES_WINDOW_MS } from '@shareat/domain';

/**
 * T-721 rule 7 - the wrong-code limiter: 40 wrong tries per 10 minutes per client address (an IPv6 address by its /64), 30 per 10 minutes per code value. ONLY a wrong code
 * is counted (`record`); a right code, a full table or an ended code is never counted, so a busy table is never locked out by its own diners. `blocked` peeks without counting.
 * On top of those, ONE global ceiling (1000 wrong CODE tries per 10 minutes across all addresses) pauses joining by code for the rest of the window; a QR join never reads it.
 * Memory only (the customer server is one process): a restart forgets the counts. Keys are keyed hashes, never an address or a code. The limits are constants in the domain's
 * constants file, not business values.
 */
export interface WrongTryLimiter {
  blocked(ipKey: string, codeKey: string): boolean;
  /** T-757: the address half of `blocked` alone (40 wrong tries from this address in the window). */
  addressBlocked(ipKey: string): boolean;
  /** True while the global ceiling of wrong code tries is reached in the current window. */
  paused(): boolean;
  /** Counts one wrong try. `globally` = it was a wrong CODE (not a forged QR). Returns true exactly once per window: on the try that reaches the global ceiling. */
  record(ipKey: string, codeKey: string, globally?: boolean): boolean;
  size(): number;
}

interface Win {
  start: number;
  count: number;
}

export function createWrongTryLimiter(o: { now: () => number; maxKeys?: number }): WrongTryLimiter {
  const maxKeys = o.maxKeys ?? 20_000;
  const ips = new Map<string, Win>();
  const codes = new Map<string, Win>();
  // shortcut: in-memory, resets on restart and per process; move to a shared store when the customer app runs more than one process
  let global: Win | undefined;
  const live = (m: Map<string, Win>, k: string): Win | undefined => {
    const w = m.get(k);
    if (w && o.now() - w.start < DINER_WRONG_TRIES_WINDOW_MS) return w;
    if (w) m.delete(k);
    return undefined;
  };
  const bump = (m: Map<string, Win>, k: string): void => {
    const w = live(m, k);
    if (w) {
      w.count += 1;
      return;
    }
    if (m.size >= maxKeys) m.clear(); // a flood can forget counts, never grow memory
    m.set(k, { start: o.now(), count: 1 });
  };
  return {
    blocked: (ipKey, codeKey) => (live(ips, ipKey)?.count ?? 0) >= DINER_WRONG_TRIES_PER_IP || (live(codes, codeKey)?.count ?? 0) >= DINER_WRONG_TRIES_PER_CODE,
    addressBlocked: (ipKey) => (live(ips, ipKey)?.count ?? 0) >= DINER_WRONG_TRIES_PER_IP,
    paused: () => {
      if (global && o.now() - global.start >= DINER_WRONG_TRIES_WINDOW_MS) global = undefined;
      return (global?.count ?? 0) >= DINER_WRONG_TRIES_GLOBAL;
    },
    record: (ipKey, codeKey, globally = false) => {
      bump(ips, ipKey);
      bump(codes, codeKey);
      if (!globally) return false;
      if (!global || o.now() - global.start >= DINER_WRONG_TRIES_WINDOW_MS) global = { start: o.now(), count: 0 };
      global.count += 1;
      return global.count === DINER_WRONG_TRIES_GLOBAL;
    },
    size: () => ips.size + codes.size,
  };
}

let shared = createWrongTryLimiter({ now: Date.now });
export const wrongTries = (): WrongTryLimiter => shared;
/** Tests only. */
export function resetWrongTriesForTests(now: () => number = Date.now): void {
  shared = createWrongTryLimiter({ now });
}
