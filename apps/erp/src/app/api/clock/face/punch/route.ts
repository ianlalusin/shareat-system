import { recordOnlineFacePunch } from '@shareat/domain';
import { readTerminalCall, reply } from '../_terminal';

export const dynamic = 'force-dynamic';

/**
 * T-659 S4 (BOSS H2) - the ONLINE face punch. The tablet sends the punch here with its terminal ID token: the passcode(s), the selfie embedding and the challenge facts travel in this
 * request body only, over TLS, and are verified server-side directly (`recordOnlineFacePunch`). They are never written to Firestore or IndexedDB. The photo was already put in the
 * write-only intake folder by the tablet; the server decodes it before keeping it.
 * Answers: 200 `{ ok: true, verdict }` (the one word the tablet standing there is told), 401 wrong passcode, 429 paused (the tablet then seals the punch and queues it; the relay
 * retries it after the pause), 4xx/5xx otherwise. `deviceId` and `storeId` come from the VERIFIED token, never from the body.
 */
export async function POST(request: Request): Promise<Response> {
  const call = await readTerminalCall(request, 'punch');
  if (!call.ok) return call.response;
  const result = await recordOnlineFacePunch({ terminalId: call.terminal.deviceId, storeId: call.terminal.storeId, body: call.body });
  if (result.ok) return reply(200, { ok: true, recorded: true, verdict: result.verdict });
  const status = result.kind === 'wrong_passcode' ? 401 : result.kind === 'paused' ? 429 : result.kind === 'terminal' ? 403 : 422;
  return reply(status, { ok: false, kind: result.kind, message: result.message, ...(result.triesLeft !== undefined ? { triesLeft: result.triesLeft } : {}), ...(result.waitSeconds !== undefined ? { waitSeconds: result.waitSeconds } : {}) });
}
