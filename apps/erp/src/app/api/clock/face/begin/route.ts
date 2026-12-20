import { AuthenticationError, CLOCK_PASSCODE_REFUSED } from '@shareat/auth';
import { beginFaceClock, RefusalError } from '@shareat/domain';
import { readTerminalCall, reply } from '../_terminal';

export const dynamic = 'force-dynamic';

/**
 * T-659 S2 / S4 - "who is this", asked by the clock tablet in face mode BEFORE the camera opens (online only; offline the keypad accepts the code and the punch is sealed and queued).
 * The tablet proves itself with its own Firebase ID token; the terminal row names the organisation, never the request. Body: `{ employeeId, passcode }` (the Employee ID, 1 to 3 digits, then the six-digit PIN; never logged).
 * Answers a photo-free greeting (FIRST NAME ONLY: never the staff code, BOSS H1), the employment id (an opaque uuid the tablet roster already holds), whether that person has an
 * enrolled face, and the one-step challenge with a nonce signed for THIS terminal, person and passcode. One request out of the tablet per-minute allowance (429 when spent).
 * A wrong passcode is the one throttled sentence and records nothing; 401 for a bad token or passcode, 429 for a pause, 403 when the tablet or store is not set up. Never cached.
 */
export async function POST(request: Request): Promise<Response> {
  const call = await readTerminalCall(request, 'begin');
  if (!call.ok) return call.response;
  const passcode = typeof call.body.passcode === 'string' ? call.body.passcode : '';
  const employeeId = typeof call.body.employeeId === 'string' ? call.body.employeeId : '';
  try {
    const result = await beginFaceClock({ terminalId: call.terminal.deviceId, storeId: call.terminal.storeId, employeeId, passcode });
    return reply(200, { ok: true, ...result });
  } catch (err) {
    if (err instanceof AuthenticationError) {
      // T-761 (C3): the numbers behind the sentence (tries left; seconds to wait) travel as data, so the keypad can count down without parsing words.
      return reply(err.throttled ? 429 : 401, { ok: false, message: err.message || CLOCK_PASSCODE_REFUSED, ...(err.triesLeft !== undefined ? { triesLeft: err.triesLeft } : {}), ...(err.waitSeconds !== undefined ? { waitSeconds: err.waitSeconds } : {}) });
    }
    if (err instanceof RefusalError) return reply(403, { ok: false, message: err.message });
    throw err;
  }
}
