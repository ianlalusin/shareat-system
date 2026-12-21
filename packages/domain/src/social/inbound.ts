/**
 * The Messenger webhook's domain side. T-654 S1. Two doors, both UNAUTHENTICATED by session: the signature (POST) and the verify token (GET) are the gates.
 *
 *  - GET (Meta's handshake): `hub.mode=subscribe` and a `hub.verify_token` that equals the verify token of some ACTIVE channel (constant time, every channel compared, none skipped) -> the
 *    challenge is echoed back. Anything else is refused and nothing is revealed.
 *  - POST: the HMAC-SHA256 of the RAW body must match the app secret of at least one channel, checked BEFORE the body is parsed. Then each customer message of a verified, active page is
 *    stored once (a retried delivery is a no-op, by Meta's message id) and its conversation reopened with the 24-hour window moved. An entry for a page that is not connected, or whose
 *    secret did not verify THIS body, is ignored. Echoes, reads, deliveries and postbacks are dropped; an attachment with no text is stored as a placeholder.
 *
 * ⛔ This file never logs customer text, a token or a secret: a log line carries a page id, a count, nothing else.
 * ⛔ The AI draft is NOT made here. `receiveWebhook` returns the conversations that need one, and the route runs the drafter AFTER the 200 has gone to Meta.
 */
import { logger } from '@shareat/core/logger';
import { socialRepo, withSystemOrgPrincipal } from '@shareat/db';
import type { HubDeps } from '../ai/shared';
import { openWebhookSecrets } from './channels';
import { recordWebhookDelivery } from './webhook-health';
import { MAX_EVENT_AGE_MS, parseWebhook, secretsEqual, SIGNATURE_SHAPE, signatureMatches, type InboundEvent } from './meta';

export interface WebhookDeps extends HubDeps {
  /** Test seam: the channel directory. Production reads `social_channel_directory()`. */
  readonly directory?: () => Promise<socialRepo.DirectoryRow[]>;
  /** Test seam: the one read of every page's secrets (production: `socialRepo.webhookSecrets`). */
  readonly readSecrets?: typeof socialRepo.webhookSecrets;
  /** Test seam: the clock. */
  readonly now?: () => Date;
}

export type HandshakeInput = { readonly mode: string | null; readonly token: string | null; readonly challenge: string | null };
export type HandshakeResult = { readonly ok: true; readonly challenge: string } | { readonly ok: false };

/** Meta's `hub.challenge` is a number as text; anything with other characters is not echoed (it could carry markup into whatever reads the reply). */
const CHALLENGE = /^[A-Za-z0-9_-]{1,200}$/;

export async function verifyWebhookHandshake(input: HandshakeInput, deps: WebhookDeps = {}): Promise<HandshakeResult> {
  if (input.mode !== 'subscribe' || !input.token || !input.challenge || !CHALLENGE.test(input.challenge)) return { ok: false };
  const dir = (await (deps.directory ?? socialRepo.channelDirectory)()).filter((c) => c.status === 'active');
  const { secrets } = await openWebhookSecrets(dir, deps, 'verify');
  let matched = false;
  for (const c of dir) {
    const s = secrets.get(c.channelId);
    // every active channel is compared, so the answer's timing does not say which one matched
    if (s?.verifyToken != null && secretsEqual(input.token, s.verifyToken)) matched = true;
  }
  return matched ? { ok: true, challenge: input.challenge } : { ok: false };
}

export interface DraftRequest {
  readonly orgId: string;
  readonly channelId: string;
  readonly conversationId: string;
}

export type WebhookOutcome =
  | { readonly status: 401; readonly reason: 'no_signature' | 'signature_mismatch' }
  | { readonly status: 400 }
  | { readonly status: 200; readonly stored: number; readonly ignored: number; readonly stale: number; readonly drafts: readonly DraftRequest[] };

export async function receiveWebhook(raw: Buffer, signatureHeader: string | null, deps: WebhookDeps = {}): Promise<WebhookOutcome> {
  // 0. the cheapest reject: a header that is not `sha256=<64 hex>` is refused before the directory, a transaction or a decrypt is touched
  if (signatureHeader === null || !SIGNATURE_SHAPE.test(signatureHeader)) {
    recordWebhookDelivery({ outcome: 'no_signature' });
    return { status: 401, reason: 'no_signature' };
  }
  // 1. the signature, against the raw bytes, before anything else is read. All connected pages' secrets are read in ONE transaction.
  const dir = await (deps.directory ?? socialRepo.channelDirectory)();
  const { secrets, unreadable } = await openWebhookSecrets(dir, deps, 'app');
  const verified = new Map<string, socialRepo.DirectoryRow>();
  for (const c of dir) {
    const s = secrets.get(c.channelId);
    if (s?.appSecret != null && signatureMatches(raw, signatureHeader, s.appSecret)) verified.set(`${c.platform}:${c.externalPageId}`, c);
  }
  if (verified.size === 0) {
    // T-663 R8: a page whose saved secret cannot be opened can never verify; say that on the settings screen instead of "signature mismatch".
    recordWebhookDelivery({ outcome: unreadable.length > 0 ? 'secret_unreadable' : 'signature_mismatch' });
    return { status: 401, reason: 'signature_mismatch' };
  }

  // 2. only now the body
  const events = parseWebhook(raw);
  if (events === null) {
    recordWebhookDelivery({ outcome: 'bad_body' });
    return { status: 400 };
  }

  const byChannel = new Map<string, { channel: socialRepo.DirectoryRow; events: InboundEvent[] }>();
  let ignored = 0;
  const ignoredPageIds: string[] = [];
  let stale = 0;
  const nowMs = (deps.now ?? (() => new Date()))().getTime();
  for (const e of events) {
    // an event stamped more than 24 hours ago is a replay (Meta does not deliver late): not stored, only counted
    if (nowMs - e.at.getTime() > MAX_EVENT_AGE_MS) {
      stale++;
      continue;
    }
    const channel = verified.get(`facebook:${e.pageId}`);
    if (!channel || channel.status !== 'active') {
      ignored++;
      ignoredPageIds.push(e.pageId);
      logger.info({ pageId: e.pageId }, 'social webhook: event for a page that is not connected, not verified for this body, or paused: ignored');
      continue;
    }
    const slot = byChannel.get(channel.channelId) ?? { channel, events: [] };
    slot.events.push(e);
    byChannel.set(channel.channelId, slot);
  }

  let stored = 0;
  const drafts = new Map<string, DraftRequest>();
  for (const { channel, events: list } of byChannel.values()) {
    await withSystemOrgPrincipal(channel.orgId, async (tx) => {
      for (const e of list) {
        // a retried delivery: nothing is written, and the conversation is not reopened
        if (await socialRepo.messageByExternalId(tx, channel.orgId, e.mid)) continue;
        // a timestamp from the future is clamped to now: the 24-hour window must never run past what Meta really allows
        const at = e.at.getTime() > nowMs ? new Date(nowMs) : e.at;
        const conv = await socialRepo.upsertConversationInbound(tx, { orgId: channel.orgId, channelId: channel.channelId, externalUserId: e.psid, at });
        const ins = await socialRepo.insertInboundMessage(tx, { orgId: channel.orgId, conversationId: conv.id, body: e.text, externalMessageId: e.mid, at });
        if (!ins.inserted) continue;
        stored++;
        drafts.set(conv.id, { orgId: channel.orgId, channelId: channel.channelId, conversationId: conv.id });
      }
    });
  }
  if (stale > 0) logger.info({ stale }, 'social webhook: events older than 24 hours were ignored');
  recordWebhookDelivery({ outcome: 'accepted', stored, ignored, stale, ignoredPageIds });
  return { status: 200, stored, ignored, stale, drafts: [...drafts.values()] };
}
