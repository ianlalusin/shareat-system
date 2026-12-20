/**
 * T-525 R1 - the thin glue the three POS v2 doors (apps/erp/src/app/api/pos/{events,snapshot,state}/route.ts) share: JSON replies, the capped body reader,
 * and the one place a typed domain refusal becomes a status. No SQL and no business rule here. Every reply is private to one device: never cached
 * (the snapshot overrides that with `private, no-cache` and an ETag, R7).
 */
import { logger } from '@shareat/core/logger';
import { AuthenticationError, AuthorizationError, resolvePosTablet, type PosTabletIdentity } from '@shareat/auth';
import { RefusalError } from '@shareat/db';
import { readPosTabletToken } from '@/lib/session';

export const POS_UNPAIRED = 'This tablet is not paired. Ask a manager to pair it again.';
export const POS_NOT_ALLOWED = 'You are not allowed to do that here.';
const MAX_BODY_BYTES = 512 * 1024;

export function json(status: number, body: Record<string, unknown>, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extraHeaders },
  });
}
export const fail = (status: number, error: string): Response => json(status, { ok: false, error });

/** A 304 has no body. (A named constant: the T-342 guard reads a literal `null` first argument as a null transaction.) */
const NO_BODY = null;
export const notModified = (headers: Record<string, string>): Response => new Response(NO_BODY, { status: 304, headers });

export class BodyTooLarge extends Error {}

/** The body as text, capped on ACTUAL bytes (content-length is not trusted). `maxBytes` defaults to 512 KB; a route with a smaller need passes its own. Throws `BodyTooLarge`. */
export async function readCappedText(req: Request, maxBytes: number = MAX_BODY_BYTES): Promise<string> {
  if (!req.body) return '';
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new BodyTooLarge();
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

/**
 * The pairing the tablet cookie names, or null (no cookie, forged, revoked, unused for 30 days, OR - T-766 S1, C1 - its POS switch is off: every /api/pos route reads its pairing here, so a tablet
 * set as not-a-cashier-tablet is refused by all of them, not only at sign-in). The store and pairing come from here, never from a request.
 */
export async function tabletPairing(): Promise<PosTabletIdentity | null> {
  const pairing = await resolvePosTablet(null, await readPosTabletToken());
  return pairing && pairing.posEnabled ? pairing : null;
}

/** Runs a handler; a body that is too large is 413, a typed refusal is 409 (its own sentence), anything else a logged plain 500. */
export async function guarded(route: string, run: () => Promise<Response>): Promise<Response> {
  try {
    return await run();
  } catch (err) {
    if (err instanceof BodyTooLarge) return fail(413, 'That request is too large.');
    if (err instanceof RefusalError) {
      const code = (err as { code?: unknown }).code;
      return typeof code === 'string' ? json(409, { ok: false, error: err.userMessage, code }) : fail(409, err.userMessage);
    }
    // T-663 S-07: an AuthorizationError is a 403 even with no sentence of its own (it used to fall through to a logged 500).
    if (err instanceof AuthorizationError) return fail(403, err.userMessage ?? POS_NOT_ALLOWED);
    // T-531: a wrong manager PIN, or a PIN the cap has locked out: the sentence is the one approval sentence (never the PIN).
    if (err instanceof AuthenticationError) return fail(401, err.message);
    logger.error({ route, errorName: err instanceof Error ? err.name : typeof err, code: (err as { code?: string } | null)?.code }, 'pos api: unexpected failure');
    return fail(500, 'Something went wrong on the server. Try again in a moment.');
  }
}
