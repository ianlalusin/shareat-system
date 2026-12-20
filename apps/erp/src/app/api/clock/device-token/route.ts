/**
 * T-766 S2 - `POST /api/clock/device-token`: a linked tablet trades its httpOnly tablet cookie for the one-time Firebase custom token of its clock terminal, so `/clock` signs in with no typing and no token
 * on any screen.
 *
 * ⛔ Who the caller is: ONLY the tablet cookie (`resolvePosTablet`, the auth door). The terminal, its uid and its claims come from the pairing's LIVE terminal row (`exchangeClockToken`), never from the request:
 * the body is not even read. This route ignores the POS switch on purpose (a clock-only tablet has POS off); it reports it so the clock page can offer Cashier sign-in.
 *
 * Rules, each tested (apps/erp/tests/integration/t766-s2-device-token.test.ts):
 *  - POST only (no other method is exported); the request must carry an `Origin` that is this site (a missing or foreign Origin is refused, so another site's page cannot make a tablet's browser ask);
 *  - `Cache-Control: no-store` on every answer; an unknown, removed or 30-day-dead pairing is a 401 that says nothing else;
 *  - at most 10 an hour per pairing (429); the token is never logged.
 */
import { logger } from '@shareat/core/logger';
import { resolvePosTablet } from '@shareat/auth';
import { exchangeClockToken } from '@shareat/domain';
import { createFirestoreTerminalDriver } from '@shareat/sync-firestore';
import { clockTokenAllowed } from '@/lib/clock-token-limit';
import { readPosTabletToken } from '@/lib/session';
import { withOrgPrincipal } from '../../../expenses/lib';

const reply = (status: number, body: Record<string, unknown>): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });

/** Origin must be present and its host must equal `x-forwarded-host ?? host` (the app sits behind a proxy). Same rule as the upload route. */
function sameOrigin(headers: Headers): boolean {
  const origin = headers.get('origin');
  if (!origin) return false;
  const expected = (headers.get('x-forwarded-host') ?? headers.get('host') ?? '').split(',')[0]?.trim().toLowerCase();
  if (!expected) return false;
  try {
    return new URL(origin).host.toLowerCase() === expected;
  } catch {
    return false;
  }
}

export async function POST(request: Request): Promise<Response> {
  if (!sameOrigin(request.headers)) return reply(403, { ok: false, result: 'refused' });
  try {
    const pairing = await resolvePosTablet(null, await readPosTabletToken());
    if (!pairing) return reply(401, { ok: false, result: 'unpaired' });
    if (!clockTokenAllowed(pairing.pairingId)) return reply(429, { ok: false, result: 'slow_down' });

    const driver = createFirestoreTerminalDriver();
    const out = await withOrgPrincipal(pairing.orgId, (tx) => exchangeClockToken(tx, driver, pairing));
    if (out.kind === 'no_clock') return reply(200, { ok: true, result: 'no_clock', posEnabled: pairing.posEnabled });
    return reply(200, { ok: true, result: 'token', customToken: out.customToken, posEnabled: pairing.posEnabled });
  } catch (err) {
    // The class only: never a message (it could echo a row) and never the token.
    logger.error({ route: 'clock/device-token', errorName: err instanceof Error ? err.name : typeof err }, 'clock device-token: unexpected failure');
    return reply(500, { ok: false, result: 'error' });
  }
}
