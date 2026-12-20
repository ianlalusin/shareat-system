/**
 * The clock tablet's other online calls in face mode (T-659 S4): the ONLINE punch, the server public key it seals offline punches to, and the four manager-run enrolment steps.
 * Plain `fetch` to this app's own routes with the terminal's Firebase ID token; nothing here imports the server (`clock-route-is-client-only`).
 *
 * ⛔ SECRETS. The passcode(s) and the selfie's embedding are sent in a request BODY, once, over TLS, and are never stored by this module: not in IndexedDB, not in Firestore, not in a
 * URL, not in a log. When there is no network the caller SEALS them (`seal.ts`) and parks only the ciphertext.
 */
export type PunchOutcome =
  /** Recorded. `verdict` is the one word the person is told (never a score); null when the server replayed a punch it already had. */
  | { kind: 'recorded'; verdict: 'matched' | 'flagged' | 'no_face' | 'override' | null }
  /** The server said no and recorded nothing: a wrong passcode. The person is told, and nothing is parked. */
  | { kind: 'wrong_passcode'; message: string; triesLeft?: number; waitSeconds?: number }
  /** The passcode pad is paused (too many wrong passcodes). Nothing recorded yet: the caller seals the punch and queues it; the server retries it after the pause. */
  | { kind: 'paused'; message: string }
  /** No network, no answer in time, or a server fault: the punch must be sealed and queued (it was NOT recorded as far as we know). */
  | { kind: 'offline' }
  /** The server refused for another reason (the tablet is not set up, the request was rejected). */
  | { kind: 'rejected'; message: string; waitSeconds?: number };

const PUNCH_TIMEOUT_MS = 8000;

async function post(path: string, idToken: string, body: unknown, fetcher: typeof fetch, timeoutMs: number): Promise<{ status: number; json: Record<string, unknown> | null } | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetcher(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${idToken}` },
      body: JSON.stringify(body),
      signal: controller.signal,
      cache: 'no-store',
    });
    return { status: res.status, json: (await res.json().catch(() => null)) as Record<string, unknown> | null };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** POST `/api/clock/face/punch`. `body` carries the plaintext punch fields and the secrets; it is JSON-encoded into the request and goes nowhere else. */
export async function postFacePunch(idToken: string, body: Record<string, unknown>, fetcher: typeof fetch = fetch): Promise<PunchOutcome> {
  const res = await post('/api/clock/face/punch', idToken, body, fetcher, PUNCH_TIMEOUT_MS);
  if (!res || !res.json) return { kind: 'offline' };
  const message = typeof res.json.message === 'string' ? res.json.message : 'That did not work.';
  if (res.status === 200 && res.json.ok === true) {
    const v = res.json.verdict;
    return { kind: 'recorded', verdict: v === 'matched' || v === 'flagged' || v === 'no_face' || v === 'override' ? v : null };
  }
  if (res.status >= 500) return { kind: 'offline' };
  // T-761 (C3): the numbers behind the sentence travel as data (tries left; seconds to wait).
  const triesLeft = typeof res.json.triesLeft === 'number' ? res.json.triesLeft : undefined;
  const waitSeconds = typeof res.json.waitSeconds === 'number' ? res.json.waitSeconds : undefined;
  if (res.status === 401) return { kind: 'wrong_passcode', message, ...(triesLeft !== undefined ? { triesLeft } : {}), ...(waitSeconds !== undefined ? { waitSeconds } : {}) };
  if (res.status === 429) return { kind: 'paused', message };
  return { kind: 'rejected', message, ...(waitSeconds !== undefined ? { waitSeconds } : {}) };
}

/** GET the server public key for sealing offline punches. Null when offline or the server has none yet. */
export async function fetchSealKey(idToken: string, fetcher: typeof fetch = fetch): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetcher('/api/clock/face/key', { headers: { authorization: `Bearer ${idToken}` }, signal: controller.signal, cache: 'no-store' });
    const body = (await res.json().catch(() => null)) as { ok?: boolean; publicKey?: unknown } | null;
    return res.ok && body?.ok === true && typeof body.publicKey === 'string' ? body.publicKey : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// ── Enrolment (manager-run, online only) ───────────────────────────────────────────────────────────────────────────────────────
export type EnrolOutcome<T> = { kind: 'ok'; data: T } | { kind: 'refused'; message: string; paused: boolean } | { kind: 'offline' };

export interface EnrolStartData {
  managerFirstName: string;
  notice: { version: number; body: string } | null;
  people: { employmentId: string; enrolled: boolean; consented: boolean }[];
}

async function enrolCall<T>(step: 'start' | 'consent' | 'capture' | 'revoke', idToken: string, body: Record<string, unknown>, fetcher: typeof fetch): Promise<EnrolOutcome<T>> {
  const res = await post(`/api/clock/face/enrol/${step}`, idToken, body, fetcher, 15_000);
  if (!res || !res.json) return { kind: 'offline' };
  if (res.status >= 500) return { kind: 'offline' };
  if (res.status === 200 && res.json.ok === true) return { kind: 'ok', data: res.json as unknown as T };
  return { kind: 'refused', message: typeof res.json.message === 'string' ? res.json.message : 'That did not work.', paused: res.status === 429 };
}

export const enrolStart = (idToken: string, manager: { managerEmployeeId: string; managerPasscode: string }, fetcher: typeof fetch = fetch) => enrolCall<EnrolStartData>('start', idToken, { ...manager }, fetcher);
export const enrolConsent = (idToken: string, input: { managerEmployeeId: string; managerPasscode: string; employmentId: string; staffPasscode: string; noticeVersion: number }, fetcher: typeof fetch = fetch) =>
  enrolCall<{ noticeVersion: number }>('consent', idToken, input, fetcher);
export const enrolCapture = (idToken: string, input: { managerEmployeeId: string; managerPasscode: string; employmentId: string; captures: { embedding: number[]; quality: number }[] }, fetcher: typeof fetch = fetch) =>
  enrolCall<{ enrolmentTemplates: number; noticeVersion: number }>('capture', idToken, input, fetcher);
export const enrolRevoke = (idToken: string, input: { managerEmployeeId: string; managerPasscode: string; employmentId: string; reason: string }, fetcher: typeof fetch = fetch) =>
  enrolCall<{ revoked: number }>('revoke', idToken, input, fetcher);
