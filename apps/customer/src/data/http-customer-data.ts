/**
 * T-721 (diner app C1) - the real CustomerData: the table join talks to /api/diner (this and http-lobby-data are the only files that may call `fetch(`).
 * The diner is identified by HttpOnly cookies the server sets; this layer never sees them. Everything beyond joining (menu, orders, bill, feedback, sign-up) arrives in
 * C2/C3: until then each of those answers "Not available yet" instead of showing made-up data. `base` is '' on the web (same origin); the APK passes the server origin.
 */
import type { CustomerData } from './customer-data';
import type { FeedbackOutcome, FeedbackState, PromoBanner, Result, TableSession } from './types';

export const NOT_AVAILABLE_YET = 'Not available yet.';
const UNREACHABLE = 'Could not reach the server. Check your connection and try again.';

const na = <T>(): Promise<Result<T>> => Promise.resolve({ ok: false, reason: NOT_AVAILABLE_YET });

export function createHttpCustomerData(base: string): CustomerData {
  async function post(path: string, body: Record<string, unknown>): Promise<Result<TableSession>> {
    let res: Response;
    try {
      res = await fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'include', body: JSON.stringify(body) });
    } catch {
      return { ok: false, reason: UNREACHABLE };
    }
    type Reply = { ok?: boolean; error?: string; session?: TableSession };
    const json: Reply | null = await res.json().then((j: unknown) => j as Reply, () => null);
    if (res.ok && json?.ok && json.session) return { ok: true, value: json.session };
    return { ok: false, reason: typeof json?.error === 'string' && json.error.length > 0 ? json.error : UNREACHABLE };
  }
  async function get<T>(url: string, key: string): Promise<Result<T>> {
    let res: Response;
    try {
      res = await fetch(url, { method: 'GET', credentials: 'include', cache: 'no-store' });
    } catch {
      return { ok: false, reason: UNREACHABLE };
    }
    const json: Record<string, unknown> | null = await res.json().then((j: unknown) => j as Record<string, unknown>, () => null);
    if (res.ok && json?.ok === true && key in json) return { ok: true, value: json[key] as T };
    return { ok: false, reason: typeof json?.error === 'string' && json.error.length > 0 ? json.error : UNREACHABLE };
  }
  async function sendFeedback(rating: number, text: string, name: string | undefined): Promise<Result<FeedbackOutcome>> {
    let res: Response;
    try {
      res = await fetch(`${base}/api/diner/feedback`, { method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'include', body: JSON.stringify({ rating, suggestion: text, name }) });
    } catch {
      return { ok: false, reason: UNREACHABLE };
    }
    const json: { ok?: boolean; error?: string; outcome?: FeedbackOutcome } | null = await res.json().then((j: unknown) => j as { ok?: boolean; error?: string; outcome?: FeedbackOutcome }, () => null);
    if (res.ok && json?.ok && json.outcome) return { ok: true, value: json.outcome };
    return { ok: false, reason: typeof json?.error === 'string' && json.error.length > 0 ? json.error : UNREACHABLE };
  }
  return {
    joinByPin: (pin) => post('/api/diner/join-code', { code: pin }),
    joinByQr: (qrToken) => post('/api/diner/join-qr', { token: qrToken }),
    getMenu: () => na(),
    getBanners: () => get<PromoBanner[]>(`${base}/api/diner/banners`, 'banners'),
    placeOrder: () => na(),
    getOrders: () => na(),
    getBill: () => na(),
    // The table and the phone come from the signed cookie the server set, never from these arguments.
    submitFeedback: (_sessionId, _participantId, rating, text, name) => sendFeedback(rating, text, name),
    getFeedbackState: () => get<FeedbackState>(`${base}/api/diner/feedback`, 'state'),
    requestSignUpCode: () => na(),
    signUp: () => na(),
    signIn: () => na(),
    subscribe: () => () => undefined,
  };
}
