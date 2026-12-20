/**
 * Shared by the clock tablet face routes (T-659 S2 / S4). The tablet proves itself with its own Firebase ID token (`Authorization: Bearer ...`, the deviceId + storeId claims T-159
 * minted); a person token has no deviceId and is refused. Every route also takes ONE request out of the tablet per-minute allowance (BOSS H1: a per-terminal-token request limit),
 * so a stolen token cannot hammer the passcode check. Nothing here is ever logged: not the token, not a passcode.
 */
import { faceRateLimiters } from '@shareat/domain';
import { verifyTerminalIdToken } from '@shareat/sync-firestore';
import { BodyTooLarge, readCappedText } from '@/lib/pos-api';

export const headers = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };
export const reply = (status: number, body: Record<string, unknown>): Response => new Response(JSON.stringify(body), { status, headers });

export type TerminalCall = { ok: true; terminal: { deviceId: string; storeId: string }; body: Record<string, unknown> } | { ok: false; response: Response };

/** Largest request body a face route reads. A punch carries a 1024-float embedding (about 12 KB) and, offline, a sealed blob of about 20 KB. */
const MAX_BODY_BYTES = 256 * 1024;

export async function readTerminalCall(request: Request, limiter: 'begin' | 'punch' | 'enrol', opts: { needsBody: boolean } = { needsBody: true }): Promise<TerminalCall> {
  const bearer = /^Bearer\s+(.+)$/i.exec(request.headers.get('authorization') ?? '')?.[1] ?? '';
  const terminal = await verifyTerminalIdToken(bearer);
  if (!terminal) return { ok: false, response: reply(401, { ok: false, message: 'This tablet is not signed in. Pair it again.' }) };
  // Keyed by the verified terminal id, so one tablet cannot spend another allowance and a rotated token does not reset it.
  if (!faceRateLimiters()[limiter].allow(terminal.deviceId)) {
    return { ok: false, response: reply(429, { ok: false, message: 'Too many tries. Wait a minute.' }) };
  }
  if (!opts.needsBody) return { ok: true, terminal, body: {} };
  const declared = Number(request.headers.get('content-length') ?? 0);
  if (declared > MAX_BODY_BYTES) return { ok: false, response: reply(413, { ok: false, message: 'That request is too large.' }) };
  try {
    // T-760 S-19: capped while it is read (the declared length above is only a quick refusal; a chunked body has none).
    const text = await readCappedText(request, MAX_BODY_BYTES);
    const body = JSON.parse(text) as unknown;
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('not an object');
    return { ok: true, terminal, body: body as Record<string, unknown> };
  } catch (err) {
    if (err instanceof BodyTooLarge) return { ok: false, response: reply(413, { ok: false, message: 'That request is too large.' }) };
    return { ok: false, response: reply(400, { ok: false, message: 'That request could not be read.' }) };
  }
}
