/**
 * Common wrapper of the four enrolment routes (T-659 S4): verify the tablet, spend one request, run the domain call, and turn its refusals into sentences. The MANAGER Employee ID and passcode are in
 * the body of every call (the calls are stateless); a wrong one is the one throttled sentence, exactly as at the keypad.
 */
import { AuthenticationError, AuthorizationError } from '@shareat/auth';
import { RefusalError } from '@shareat/domain';
import { readTerminalCall, reply } from '../_terminal';

export async function runEnrolStep(
  request: Request,
  work: (id: { terminalId: string; storeId: string; managerEmployeeId: string; managerPasscode: string }, body: Record<string, unknown>) => Promise<Record<string, unknown>>,
): Promise<Response> {
  const call = await readTerminalCall(request, 'enrol');
  if (!call.ok) return call.response;
  const managerPasscode = typeof call.body.managerPasscode === 'string' ? call.body.managerPasscode : '';
  const managerEmployeeId = typeof call.body.managerEmployeeId === 'string' ? call.body.managerEmployeeId : '';
  try {
    const out = await work({ terminalId: call.terminal.deviceId, storeId: call.terminal.storeId, managerEmployeeId, managerPasscode }, call.body);
    return reply(200, { ok: true, ...out });
  } catch (err) {
    if (err instanceof AuthenticationError) return reply(err.throttled ? 429 : 401, { ok: false, message: err.message });
    if (err instanceof RefusalError) return reply(422, { ok: false, message: err.message });
    if (err instanceof AuthorizationError) return reply(403, { ok: false, message: 'That passcode does not belong to someone who may enrol faces at this store.' });
    throw err;
  }
}
