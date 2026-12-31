/**
 * T-526 R3 - usePosState as a pure reducer plus an injected `fetch` (the hook in `use-pos-state.ts` only schedules it).
 * Two failures in a row flip to Offline; a 304 keeps the body as it was; a hidden tab makes no request.
 */
import { SERVER_FAILED_SENTENCE } from '@/lib/action-failure';

export interface PosStateBody {
  stateVersion: number;
  openStands: unknown[] | null;
  kitchenQueue: unknown[] | null;
  refillQueue: unknown[] | null;
  /** T-529: the open package tables (the refill picker and heads list); null for a person who holds neither request_pos_refill nor confirm_pos_heads. */
  refillTables?: unknown[] | null;
  /** T-681 S3: pending change requests (see PosContext). */
  changeRequests?: unknown[] | null;
  /** T-654 S2: today's sold-out marks of the store (the live list; every tablet greys the item within one poll). null for a person who neither sells nor asks for refills; absent from an older server. */
  soldOut?: { menuItemId: string; variantId: string | null }[] | null;
  /** T-654 S2: the business day `soldOut` was made for (null when soldOut is; absent from an older server). */
  soldOutDate?: string | null;
}
export interface PosPollSignals {
  p?: string;
  l?: string;
  b?: string;
  f?: number;
}
export interface PosState {
  body: PosStateBody | null;
  failures: number;
  online: boolean;
  /** Lightweight change fingerprints from `/api/pos/state`'s `x-pos-signals` header; absent when the server did not send one. */
  signals?: PosPollSignals;
  /** Clock time (ms) of the FIRST failed poll of the current streak: "No internet since HH:MM". Absent while the last poll got an answer. */
  failingSinceMs?: number;
  /** 401: the server answered, so we are online, but the session ended. Set only while true. */
  signedOut?: true;
  /** T-676 R5: set with `signedOut` when another tablet's cashier sign-in ended this one (the reason line). `signedOutBy` is that tablet's name, when known. */
  signedOutReason?: 'superseded';
  signedOutBy?: string | null;
  /** 403: the server answered and the person no longer holds this store. The last body is kept. Set only while true. */
  forbidden?: true;
  /** C-06: the server's own sentence for a 403 (its `{error}`), when it gave one; the shell falls back to POS_STORE_ACCESS_LOST. */
  forbiddenMessage?: string;
  /** C-06: a 5xx that carried the server's `{error}`: the server ANSWERED, so this is not offline. The sentence for the shell's banner. */
  serverError?: string;
  /** Any other 4xx: the server answered (so online, state kept) but refused the request. The code, for the shell's banner. */
  httpError?: number;
  /** C-20: that 4xx's own `{ error }` sentence, when it sent one. */
  httpMessage?: string;
}
export type PosStateEvent =
  | { type: 'ok'; body: PosStateBody; signals?: PosPollSignals }
  | { type: 'not_modified'; signals?: PosPollSignals }
  | { type: 'failure'; atMs?: number }
  | { type: 'unauthorized'; reason?: 'superseded'; byTablet?: string | null }
  | { type: 'forbidden'; message?: string }
  | { type: 'server_error'; message: string }
  | { type: 'http_error'; status: number; message?: string };

/** The server answered but there is no list of open stands: an error, or a good answer without one. */
export const openStandsFailed = (s: PosState): boolean => Boolean(s.signedOut || s.forbidden || s.serverError || s.httpError || (s.body && s.body.openStands === null));

export const initialPosState: PosState = { body: null, failures: 0, online: true };

/** Failures in a row before the pill says Offline (about 6 s at the 3 s poll). A protocol rhythm, not a setting. */
const OFFLINE_AFTER_FAILURES = 2;

function sameSignals(a: PosPollSignals | undefined, b: PosPollSignals | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.p === b.p && a.l === b.l && a.b === b.b && a.f === b.f;
}

function parseSignals(res: Response): PosPollSignals | undefined {
  const raw = res.headers?.get?.('x-pos-signals');
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return undefined;
    const o = parsed as Record<string, unknown>;
    const out: PosPollSignals = {};
    if (typeof o.p === 'string') out.p = o.p;
    if (typeof o.l === 'string') out.l = o.l;
    if (typeof o.b === 'string') out.b = o.b;
    if (typeof o.f === 'number' && Number.isFinite(o.f)) out.f = o.f;
    return out; // a header with no key for a signal CLEARS it (the screen falls back to its own beat); only a missing or unreadable header keeps the old ones
  } catch {
    return undefined;
  }
}

export function reducePosState(state: PosState, event: PosStateEvent): PosState {
  if (event.type === 'ok') {
    const nextSig = event.signals ?? state.signals;
    return { body: event.body, failures: 0, online: true, ...(nextSig ? { signals: sameSignals(state.signals, nextSig) ? state.signals : nextSig } : {}) };
  }
  if (event.type === 'not_modified') {
    const nextSig = event.signals ?? state.signals;
    return { body: state.body, failures: 0, online: true, ...(nextSig ? { signals: sameSignals(state.signals, nextSig) ? state.signals : nextSig } : {}) };
  }
  // 401 and 403 are answers from the server: reachable, so never "offline" and the failure streak resets.
  if (event.type === 'unauthorized') {
    return { body: state.body, failures: 0, online: true, signedOut: true, ...(event.reason === 'superseded' ? { signedOutReason: 'superseded' as const, signedOutBy: event.byTablet ?? null } : {}) };
  }
  if (event.type === 'forbidden') return { body: state.body, failures: 0, online: true, forbidden: true, ...(event.message ? { forbiddenMessage: event.message } : {}) };
  if (event.type === 'server_error') return { body: state.body, failures: 0, online: true, serverError: event.message };
  if (event.type === 'http_error') return { body: state.body, failures: 0, online: true, httpError: event.status, ...(event.message ? { httpMessage: event.message } : {}) };
  const failures = state.failures + 1;
  const since = state.failingSinceMs ?? event.atMs;
  return { body: state.body, failures, online: failures < OFFLINE_AFTER_FAILURES, ...(since === undefined ? {} : { failingSinceMs: since }) };
}

export async function pollPosState(
  deps: { fetch: typeof fetch; storeId: string; visibilityState: () => 'visible' | 'hidden'; nowMs?: () => number },
  state: PosState,
): Promise<PosState> {
  if (deps.visibilityState() === 'hidden') return state;
  const since = state.body?.stateVersion ?? -1;
  const failure = (): PosState => reducePosState(state, { type: 'failure', atMs: (deps.nowMs ?? Date.now)() });
  try {
    const res = await deps.fetch(`/api/pos/state?since=${since}&storeId=${encodeURIComponent(deps.storeId)}`, { credentials: 'same-origin' });
    const signals = parseSignals(res);
    if (res.status === 304) return reducePosState(state, signals ? { type: 'not_modified', signals } : { type: 'not_modified' });
    if (res.status === 401) {
      // T-676 R5: the 401 body may say another tablet signed in. A body that is not JSON (a proxy page) is just a plain sign-out.
      const why = (await res.json().catch(() => null)) as { reason?: unknown; byTablet?: unknown } | null;
      return reducePosState(state, why?.reason === 'superseded' ? { type: 'unauthorized', reason: 'superseded', byTablet: typeof why.byTablet === 'string' ? why.byTablet : null } : { type: 'unauthorized' });
    }
    if (res.status === 403) {
      const message = await serverSentence(res);
      return reducePosState(state, message ? { type: 'forbidden', message } : { type: 'forbidden' });
    }
    // Only a network failure or a 5xx means the server is not usable; any other 4xx is an answer, so the state is kept and the shell says so.
    if (res.status >= 400 && res.status < 500) {
      const message = await serverSentence(res);
      return reducePosState(state, message ? { type: 'http_error', status: res.status, message } : { type: 'http_error', status: res.status });
    }
    if (!res.ok) {
      // C-06: ANY 5xx (the server's own `{error}`, or a proxy 502/504 HTML page) is an ANSWER: the server is reachable and has a problem, so online-with-a-server-problem, never "No internet". Only no response at all is offline.
      if (res.status >= 500) return reducePosState(state, { type: 'server_error', message: (await serverSentence(res)) ?? SERVER_FAILED_SENTENCE });
      return failure();
    }
    const body = (await res.json()) as PosStateBody;
    return reducePosState(state, signals ? { type: 'ok', body, signals } : { type: 'ok', body });
  } catch (err) {
    // LOW: the poll runs every 3 s; log once per streak (its first failure), not on every tick of an outage.
    if (state.failures === 0) console.error('[pos state poll failed]', err);
    return failure();
  }
}

/** The `{ error }` sentence of a non-OK answer, or null when the body is not that. */
async function serverSentence(res: Response): Promise<string | null> {
  const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
  return typeof body?.error === 'string' && body.error.trim() !== '' ? body.error : null;
}
