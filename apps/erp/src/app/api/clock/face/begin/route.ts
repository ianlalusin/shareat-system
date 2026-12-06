import { AuthenticationError, CLOCK_PASSCODE_REFUSED } from '@shareat/auth';
import { beginFaceClock, RefusalError } from '@shareat/domain';
import { verifyTerminalIdToken } from '@shareat/sync-firestore';

export const dynamic = 'force-dynamic';

const headers = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };
const reply = (status: number, body: Record<string, unknown>): Response => new Response(JSON.stringify(body), { status, headers });

/**
 * T-659 S2 - "who is this", asked by the clock tablet in face mode BEFORE the camera opens (online only; offline the keypad accepts the code and the punch is
 * verified when it syncs). The tablet proves itself with its own Firebase ID token (`Authorization: Bearer ...`, the deviceId + storeId claims T-159 minted); a person's
 * token has no deviceId and is refused. Body: `{ passcode, orgId }` (six digits, never logged; the org is the tablet's claim from its store config, checked against the terminal row). Answers a photo-free greeting (first name), whether that person has an enrolled
 * face, and the one-step challenge with a signed nonce. A wrong passcode is the one throttled sentence and records nothing; 401 for a bad token or passcode, 403 when the
 * tablet or store is not set up for face clock-in. Never cached.
 */
export async function POST(request: Request): Promise<Response> {
  const bearer = /^Bearer\s+(.+)$/i.exec(request.headers.get('authorization') ?? '')?.[1] ?? '';
  const terminal = await verifyTerminalIdToken(bearer);
  if (!terminal) return reply(401, { ok: false, message: 'This tablet is not signed in. Pair it again.' });

  let passcode = '';
  let orgId = '';
  try {
    const body = (await request.json()) as { passcode?: unknown; orgId?: unknown };
    passcode = typeof body.passcode === 'string' ? body.passcode : '';
    orgId = typeof body.orgId === 'string' ? body.orgId : '';
  } catch {
    return reply(400, { ok: false, message: 'That request could not be read.' });
  }

  // The org is a claim used to pick the principal; anything that is not a uuid is refused before it reaches the database.
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(orgId)) return reply(403, { ok: false, message: 'This tablet is not set up for clocking. Ask your manager.' });

  try {
    const result = await beginFaceClock({ orgId, terminalId: terminal.deviceId, storeId: terminal.storeId, passcode });
    return reply(200, { ok: true, ...result });
  } catch (err) {
    if (err instanceof AuthenticationError) return reply(401, { ok: false, message: err.message || CLOCK_PASSCODE_REFUSED });
    if (err instanceof RefusalError) return reply(403, { ok: false, message: err.message });
    throw err;
  }
}
