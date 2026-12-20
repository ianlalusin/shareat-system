/**
 * The tablet's one online call in face mode: "who is this" (`POST /api/clock/face/begin`), made BEFORE the camera opens so a typo is caught at once. T-659 S2.
 * Offline, or when the server does not answer in a few seconds, the tablet carries on without it: the keypad accepts the six digits, a challenge is picked on the device
 * (marked as such: its nonce is not signed, so the server stores it as a terminal nonce), the punch is queued, and the passcode is verified when it syncs.
 * A WRONG passcode is the one outcome that is never "carry on": the server said no, so the tablet says so and records nothing.
 *
 * The Employee ID and the PIN (called the passcode here) are sent in the request body only, over the same origin, with the terminal's own Firebase ID token. It is never logged, stored or put in a URL.
 */
import { pickChallengeKind, type ChallengeKind } from './challenge';

/** The registry default of `attendance.face_challenge_seconds`, used ONLY when the server cannot be asked. A test pins it to the registry so the two cannot drift. */
export const FALLBACK_CHALLENGE_SECONDS = 8;

export interface BeginAnswer {
  firstName: string;
  /** The opaque employment id the roster mirror also carries (T-659 S4: never the staff code). Null when the server could not be asked (offline). */
  employmentId: string | null;
  enrolled: boolean;
  challenge: { kind: ChallengeKind; nonce: string; seconds: number };
}

export type BeginOutcome =
  | { kind: 'ok'; answer: BeginAnswer }
  /** The server answered and said no: the sentence to show. The passcode is wrong, paused, or the store is not set up. `paused`: slow down (the person may still ask a manager). */
  | { kind: 'refused'; message: string; paused?: boolean; triesLeft?: number; waitSeconds?: number }
  /** No network, or no answer in time. */
  | { kind: 'offline' };

const TIMEOUT_MS = 4000;

export async function beginFaceClockRemote(idToken: string, employeeId: string, passcode: string, fetcher: typeof fetch = fetch): Promise<BeginOutcome> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetcher('/api/clock/face/begin', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${idToken}` },
      body: JSON.stringify({ employeeId, passcode }),
      signal: controller.signal,
      cache: 'no-store',
    });
    const body = (await res.json().catch(() => null)) as (Partial<BeginAnswer> & { ok?: boolean; message?: string; triesLeft?: number; waitSeconds?: number }) | null;
    if (res.ok && body?.ok && body.challenge) return { kind: 'ok', answer: body as BeginAnswer };
    // A server fault (5xx) or an unreadable answer is not "wrong passcode": carry on offline-style rather than lock a person out of clocking in.
    if (res.status >= 500 || !body) return { kind: 'offline' };
    return {
      kind: 'refused',
      message: body.message ?? 'That did not work. Try again.',
      ...(res.status === 429 ? { paused: true } : {}),
      // T-761 (C3): the server's numbers behind the sentence, so the keypad can count down.
      ...(typeof body.triesLeft === 'number' ? { triesLeft: body.triesLeft } : {}),
      ...(typeof body.waitSeconds === 'number' ? { waitSeconds: body.waitSeconds } : {}),
    };
  } catch {
    return { kind: 'offline' };
  } finally {
    clearTimeout(timer);
  }
}

/** The challenge a tablet picks for itself when it cannot ask. `random` and `now` are injected for the test. The nonce is unsigned: the server will mark it a terminal nonce. */
export function localChallenge(random: number, now: number, seconds: number = FALLBACK_CHALLENGE_SECONDS): BeginAnswer['challenge'] {
  const kind = pickChallengeKind(random);
  return { kind, nonce: `local.${kind}.${now}.${Math.floor(random * 1e9).toString(36)}`, seconds };
}
