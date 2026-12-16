import { after } from 'next/server';
import { logger } from '@shareat/core/logger';
import { draftReplyForConversation, MAX_WEBHOOK_BYTES, receiveWebhook, verifyWebhookHandshake } from '@shareat/domain';
import { withOrgPrincipal } from '../../../expenses/lib';
import { webhookFailureStatus } from './status';

export const dynamic = 'force-dynamic';

/**
 * T-654 S1 - the Meta Messenger webhook. UNAUTHENTICATED by session on purpose (Meta has no session): this is the ONLY public route under /api/meta, and the gate is the signature.
 * (Next 16 has no auth middleware in this app: every route authenticates itself, and `proxy.ts` matches only the kiosk trees, so there is nothing to exclude it from; the census
 * test pins that no other file under /api/meta exists.)
 *
 *  - GET: Meta's verify handshake. `hub.mode=subscribe` and the verify token of an active channel -> the challenge, as text. Anything else -> 403 with no detail.
 *  - POST: `X-Hub-Signature-256` is the HMAC-SHA256 of the RAW body under a connected page's app secret; no match -> 401 and the body is never parsed or stored. The body is capped at
 *    256 KB (read in pieces and stopped at the cap). A signed delivery is stored once per Meta message id, and the 200 goes back at once: the AI draft runs in `after()`, never blocking Meta.
 *
 * ⛔ Nothing here logs customer text, a token or a secret.
 */
export async function GET(req: Request): Promise<Response> {
  const q = new URL(req.url).searchParams;
  try {
    const r = await verifyWebhookHandshake({ mode: q.get('hub.mode'), token: q.get('hub.verify_token'), challenge: q.get('hub.challenge') });
    if (!r.ok) return new Response('Forbidden', { status: 403, headers: { 'cache-control': 'no-store' } });
    return new Response(r.challenge, { status: 200, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });
  } catch (err) {
    logger.warn({ name: err instanceof Error ? err.name : 'error' }, 'social webhook: handshake failed');
    return new Response('Forbidden', { status: 403, headers: { 'cache-control': 'no-store' } });
  }
}

/** The request body as bytes, or null when it is larger than the cap (read in pieces and stopped, so a huge body never sits in memory). */
async function readCapped(req: Request): Promise<Buffer | null> {
  if (!req.body) return Buffer.alloc(0);
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_WEBHOOK_BYTES) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

export async function POST(req: Request): Promise<Response> {
  const raw = await readCapped(req);
  if (raw === null) return new Response('Payload too large', { status: 413 });
  try {
    const out = await receiveWebhook(raw, req.headers.get('x-hub-signature-256'));
    if (out.status !== 200) return new Response(out.status === 401 ? 'Unauthorized' : 'Bad request', { status: out.status });
    if (out.drafts.length > 0) {
      const drafts = out.drafts;
      after(async () => {
        for (const d of drafts) {
          try {
            await draftReplyForConversation((fn) => withOrgPrincipal(d.orgId, fn), d.orgId, d.conversationId);
          } catch (err) {
            logger.warn({ name: err instanceof Error ? err.name : 'error' }, 'social webhook: a draft could not be made');
          }
        }
      });
    }
    return new Response('EVENT_RECEIVED', { status: 200, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });
  } catch (err) {
    // not the error's text: it may carry a query. Meta retries a non-200, and the store is idempotent by message id.
    const status = webhookFailureStatus(err);
    logger.error({ name: err instanceof Error ? err.name : 'error', status }, 'social webhook: delivery failed');
    return new Response(status === 403 ? 'Forbidden' : status === 401 ? 'Unauthorized' : 'Server error', { status });
  }
}
