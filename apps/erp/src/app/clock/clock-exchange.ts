/**
 * T-766 S2 - the clock page's one call to the server, and only when the device has no sign-in: `POST /api/clock/device-token`. Plain `fetch`, no Server Action, no `next/headers`: the clock page may not
 * touch the server through anything that cannot be a plain request (apps/erp/tests/clock-route-is-client-only.test.ts). The page calls this once; what comes back is one of four outcomes.
 */
export const NOT_CLOCK_SENTENCE = 'This tablet is not set as a clock terminal. Ask a manager.';

export type DeviceTokenOutcome =
  /** The tablet's one-time custom token: hand it to `signInWithCustomToken` and drop it. Never shown, never stored. */
  | { readonly kind: 'token'; readonly customToken: string; readonly posEnabled: boolean }
  /** A linked tablet with no live clock terminal: the page says so and stops. */
  | { readonly kind: 'no_clock'; readonly posEnabled: boolean }
  /** No tablet cookie, or one that names no live tablet: today's pairing screen, unchanged. */
  | { readonly kind: 'unlinked' }
  | { readonly kind: 'error' };

export async function requestDeviceToken(fetchFn: typeof fetch = fetch): Promise<DeviceTokenOutcome> {
  try {
    const res = await fetchFn('/api/clock/device-token', { method: 'POST', credentials: 'same-origin', cache: 'no-store' });
    if (res.status === 401) return { kind: 'unlinked' };
    if (!res.ok) return { kind: 'error' };
    const body = (await res.json()) as { result?: unknown; customToken?: unknown; posEnabled?: unknown };
    const posEnabled = body.posEnabled === true;
    if (body.result === 'no_clock') return { kind: 'no_clock', posEnabled };
    if (body.result === 'token' && typeof body.customToken === 'string' && body.customToken.length > 0) return { kind: 'token', customToken: body.customToken, posEnabled };
    return { kind: 'error' };
  } catch {
    return { kind: 'error' };
  }
}
