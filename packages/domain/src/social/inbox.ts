/**
 * The Messenger inbox, as staff use it. T-654 S1.
 *
 * Reading and replying are gated by `reply_social_messages` (STORE scope) as the FIRST statement, at the conversation's own store (the store is read from the database, never from the
 * form). Settings and the purge are gated by `manage_social_channels` (org scope).
 *
 *  - `sendReply` refuses a reply after the 24-hour window IN THE DOMAIN (the screen only mirrors it), refuses on a paused page, and never holds a transaction open across Meta: it opens
 *    one to decide, calls the Graph API with none open, and opens another to store the sent message. A Graph error becomes one plain sentence and stores nothing as sent.
 *  - A draft is never edited. Sending inserts a new 'out' message (with the person who sent it); what the AI proposed stays as it was, and stops being "open" once a later reply exists.
 *    Discarding a draft deletes it (audited).
 *  - The retention purge deletes messages older than `social.message_retention_days` (a business rule: no hard-coded value) and the conversations left empty. Counts are audited, never text.
 */
import { authorize, can, type Actor } from '@shareat/auth';
import { toBusinessDate } from '@shareat/core/datetime';
import { auditLogRepo, socialRepo, type Tx } from '@shareat/db';
import { fetchHttpClient } from '@shareat/ai';
import type { HubDeps, TxRunner } from '../ai/shared';
import { ruleValue } from '../business-rules/rules';
import { SOCIAL_REPLY_RULES } from '../field-rules/social';
import { assertFieldRules } from '../shared/field-rules-assert';
import { gone, refuse } from '../shared/refusal';
import { openChannelSecrets } from './channels';
import { DAILY_LIMIT_SENTENCE, HOURLY_LIMIT_SENTENCE } from './drafter';
import { logger } from '@shareat/core/logger';
import { SEND_UNCONFIRMED, sendMessengerText } from './meta';

export const WINDOW_MS = 24 * 60 * 60 * 1000;

export interface InboxRow extends socialRepo.ConversationRow {
  /** Milliseconds left to reply (0 when closed). */
  readonly msLeft: number;
  readonly windowOpen: boolean;
}

/** `now` is injectable so a test can stand either side of the window. */
export function windowState(windowEndsAt: Date, now: Date): { windowOpen: boolean; msLeft: number } {
  const left = windowEndsAt.getTime() - now.getTime();
  return { windowOpen: left > 0, msLeft: Math.max(0, left) };
}

/** The stores of this organisation's channels where the person holds `reply_social_messages`. */
async function repliableStores(tx: Tx, actor: Actor): Promise<string[]> {
  const channels = await socialRepo.listChannels(tx, actor.orgId);
  const stores = [...new Set(channels.map((c) => c.storeId))];
  const ok: string[] = [];
  for (const storeId of stores) if (await can(tx, actor, 'reply_social_messages', { storeId })) ok.push(storeId);
  return ok;
}

/** Conversations of the stores the person may answer for. A person who may answer for none gets an empty list (the page itself is gated by its route capability). */
export async function listInbox(
  tx: Tx,
  actor: Actor,
  opts: { status?: 'open' | 'done' | 'all'; now?: Date; fromAt?: Date; toAt?: Date; q?: string; page?: number } = {},
): Promise<{ rows: InboxRow[]; total: number; page: number; pageSize: number }> {
  const stores = await repliableStores(tx, actor);
  const now = opts.now ?? new Date();
  const paged = await socialRepo.listConversations(tx, actor.orgId, stores, {
    status: opts.status ?? 'open',
    ...(opts.fromAt ? { fromAt: opts.fromAt } : {}),
    ...(opts.toAt ? { toAt: opts.toAt } : {}),
    ...(opts.q ? { q: opts.q } : {}),
    ...(opts.page ? { page: opts.page } : {}),
  });
  return { ...paged, rows: paged.rows.map((r) => ({ ...r, ...windowState(r.windowEndsAt, now) })) };
}

/**
 * T-665 S0b: what the inbox poller asks every few seconds. The same scope as `listInbox` (the stores where the person holds `reply_social_messages`); null when they hold it
 * for none, so the route can answer 403. No message text, only the newest customer-message time and the open-unanswered count.
 */
export async function inboxPulse(tx: Tx, actor: Actor): Promise<{ latestInboundAt: string | null; unanswered: number } | null> {
  const stores = await repliableStores(tx, actor);
  if (stores.length === 0) return null;
  const p = await socialRepo.inboxPulse(tx, actor.orgId, stores);
  return { latestInboundAt: p.latestInboundAt ? p.latestInboundAt.toISOString() : null, unanswered: p.unanswered };
}

export interface ConversationView {
  readonly head: socialRepo.ConversationHead;
  readonly messages: socialRepo.MessageRow[];
  readonly draft: { id: string; body: string } | null;
  readonly windowOpen: boolean;
  readonly msLeft: number;
  /** Why Send is disabled, as a sentence; null when it is not. */
  readonly sendBlockedReason: string | null;
  /** True while a reply is pending (not confirmed): the page offers "It reached Facebook" / "It did not reach Facebook". */
  readonly hasPendingSend: boolean;
  /** True once the pending reply is older than 60 seconds (database clock): only then may a person settle it. */
  readonly pendingSendSettleable: boolean;
  /** When the AI was not asked to draft because a limit was reached: the sentence to show instead of a draft. Null otherwise. */
  readonly draftNote: string | null;
}

export const SEND_STILL_SENDING_SENTENCE = 'This reply is still being sent. Wait a minute, then check again.';
export const SEND_PENDING_SENTENCE = 'A reply to this customer is still being sent, or was sent but not confirmed here. Look at the conversation on Facebook before sending again.';
export const WINDOW_CLOSED_SENTENCE = 'The 24-hour reply window has closed: Facebook only lets the page answer within 24 hours of the customer\'s last message, so this reply cannot be sent.';
const PAUSED_SENTENCE = 'This page is paused, so replies are switched off. An admin can resume it in Settings > Inbox pages.';

export async function getConversationView(tx: Tx, actor: Actor, conversationId: string, now: Date = new Date()): Promise<ConversationView> {
  const head = await socialRepo.getConversation(tx, actor.orgId, conversationId);
  if (!head) throw gone(`social: conversation ${conversationId.slice(0, 40)} not in org`, 'conversation');
  // the store comes from the conversation's own channel, never from the request
  await authorize(tx, actor, 'reply_social_messages', { storeId: head.storeId });
  const [messages, openDraft, limit, pendingRow] = await Promise.all([
    socialRepo.listMessages(tx, actor.orgId, head.id),
    socialRepo.openDraft(tx, actor.orgId, head.id),
    socialRepo.latestInboundLimitState(tx, actor.orgId, head.id),
    socialRepo.pendingSend(tx, actor.orgId, head.id),
  ]);
  // when the customer's newest message was refused a draft by a limit, an older draft answers an older question: it is not offered as this one's
  const draft = limit === null ? openDraft : null;
  const w = windowState(head.windowEndsAt, now);
  return {
    head,
    messages,
    draft,
    ...w,
    hasPendingSend: messages.some((m) => m.direction === 'out' && m.sendStatus === 'pending'),
    pendingSendSettleable: pendingRow?.settleable === true,
    sendBlockedReason: head.channelStatus !== 'active' ? PAUSED_SENTENCE : w.windowOpen ? null : WINDOW_CLOSED_SENTENCE,
    draftNote: draft ? null : limit === 'hourly_limit' ? HOURLY_LIMIT_SENTENCE : limit === 'daily_limit' ? DAILY_LIMIT_SENTENCE : null,
  };
}

export interface SendDeps extends HubDeps {
  readonly now?: () => Date;
}

/**
 * Sends a reply as the page and stores it as sent. Returns the stored message id.
 *
 * Idempotent against a double click and a retry: a PENDING 'out' row is inserted (and committed) BEFORE the Graph call, and the partial unique index allows one pending reply per
 * conversation. Meta's answer then marks it sent (with Meta's message id) or failed. If the write that marks it sent fails, the row stays pending, so a retry is refused instead of
 * sending the customer a second copy.
 */
export async function sendReply(run: TxRunner, actor: Actor, input: { conversationId: string; body: string }, deps: SendDeps = {}): Promise<{ messageId: string }> {
  const now = deps.now ?? (() => new Date());
  // 1. decide and write the pending row, in one transaction that is closed before the network is touched
  const plan = await run(async (tx) => {
    const head = await socialRepo.getConversation(tx, actor.orgId, input.conversationId);
    if (!head) throw gone(`social: conversation ${input.conversationId.slice(0, 40)} not in org`, 'conversation');
    await authorize(tx, actor, 'reply_social_messages', { storeId: head.storeId });
    const body = assertFieldRules(SOCIAL_REPLY_RULES, { body: input.body }).body ?? '';
    if (head.channelStatus !== 'active') throw refuse('social: the channel is paused', PAUSED_SENTENCE);
    if (!windowState(head.windowEndsAt, now()).windowOpen) throw refuse('social: the 24-hour window has closed', WINDOW_CLOSED_SENTENCE);
    const secrets = await openChannelSecrets(tx, actor.orgId, head.channelId, deps);
    if (!secrets) throw refuse('social: the page token cannot be opened', 'This page cannot send right now: its token is missing or cannot be opened. An admin can paste it again in Settings > Inbox pages.');
    if (await socialRepo.pendingSendExists(tx, actor.orgId, head.id)) throw refuse('social: a reply is already pending', SEND_PENDING_SENTENCE);
    const pending = await socialRepo.insertPendingSend(tx, { orgId: actor.orgId, conversationId: head.id, body, sentByPersonId: actor.personId });
    if (!pending) throw refuse('social: a reply is already pending', SEND_PENDING_SENTENCE);
    return { head, body, pageToken: secrets.pageToken, pendingId: pending.id };
  });
  // 2. the network, with no transaction open
  const sent = await sendMessengerText(deps.http ?? fetchHttpClient, { pageToken: plan.pageToken, psid: plan.head.externalUserId, text: plan.body });
  if (!sent.ok) {
    if (sent.ambiguous) {
      // a timeout or a dropped connection: the message may have reached the customer. The row STAYS pending (a new Send is refused, so no second copy goes out) and a person decides.
      throw refuse('social: the Graph API did not answer, the send is unconfirmed', sent.reason);
    }
    // Meta refused: nothing reached the customer, so the pending row is marked failed (and a new Send is allowed)
    try {
      await run((tx) => socialRepo.markSendFailed(tx, actor.orgId, plan.pendingId));
    } catch {
      // ⛔ no customer text and no driver error in the log. The row stays pending: the person is told to check Facebook and mark it.
      logger.warn({ conversationId: plan.head.id, pendingId: plan.pendingId }, 'social inbox: a refused send could not be marked failed; left pending');
      throw refuse('social: a refused send could not be marked failed', SEND_UNCONFIRMED);
    }
    throw refuse('social: the Graph API refused the send', sent.reason);
  }
  // 3. confirm it. If this write fails the row stays pending: the next Send is refused, never repeated.
  return run(async (tx) => {
    await authorize(tx, actor, 'reply_social_messages', { storeId: plan.head.storeId });
    const marked = await socialRepo.markSendSent(tx, actor.orgId, plan.pendingId, sent.messageId, now());
    if (!marked) {
      // a person already settled this row by hand: the send is done as far as the user is concerned. No customer text in the log.
      logger.warn({ conversationId: plan.head.id, pendingId: plan.pendingId }, 'social inbox: the pending reply was already settled by hand when the send confirmed');
      return { messageId: plan.pendingId };
    }
    await auditLogRepo.append(tx, actor.orgId, {
      actorPersonId: actor.personId,
      action: 'social_message.sent',
      storeId: plan.head.storeId,
      entityId: plan.pendingId,
      before: null,
      after: { conversation: plan.head.id, length: plan.body.length },
      source: 'web',
    });
    return { messageId: plan.pendingId };
  });
}

/**
 * A person settles a reply that is stuck pending (Facebook did not answer, or the confirming write failed): it reached Facebook ('sent') or it did not ('not_sent'). Store-scoped like the
 * other inbox actions, audited, and refused when nothing is pending. 'not_sent' lets the person send again; 'sent' records it as sent now (Meta's message id is unknown).
 */
export async function resolvePendingSend(
  tx: Tx,
  actor: Actor,
  input: { conversationId: string; outcome: 'sent' | 'not_sent' },
  now: Date = new Date(),
): Promise<{ resolved: 'sent' | 'not_sent' }> {
  const head = await socialRepo.getConversation(tx, actor.orgId, input.conversationId);
  if (!head) throw gone(`social: conversation ${input.conversationId.slice(0, 40)} not in org`, 'conversation');
  await authorize(tx, actor, 'reply_social_messages', { storeId: head.storeId });
  if (input.outcome !== 'sent' && input.outcome !== 'not_sent') throw refuse('social: outcome must be sent or not_sent', 'Choose whether the reply reached Facebook or not.');
  const pending = await socialRepo.pendingSend(tx, actor.orgId, head.id);
  if (!pending) throw refuse('social: no reply is pending', 'There is no unconfirmed reply to settle here.');
  if (!pending.settleable) throw refuse('social: the pending reply is younger than 60 seconds', SEND_STILL_SENDING_SENTENCE);
  const done = await socialRepo.resolvePending(tx, actor.orgId, pending.id, input.outcome === 'sent' ? 'sent' : 'failed', now);
  if (!done) throw refuse('social: no reply is pending', 'There is no unconfirmed reply to settle here.');
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'social_message.send_resolved',
    storeId: head.storeId,
    entityId: pending.id,
    before: { sendStatus: 'pending' },
    after: { conversation: head.id, sendStatus: input.outcome === 'sent' ? 'sent' : 'failed' },
    source: 'web',
  });
  return { resolved: input.outcome };
}

export async function setConversationDone(tx: Tx, actor: Actor, input: { conversationId: string; done: boolean }): Promise<void> {
  const head = await socialRepo.getConversation(tx, actor.orgId, input.conversationId);
  if (!head) throw gone(`social: conversation ${input.conversationId.slice(0, 40)} not in org`, 'conversation');
  await authorize(tx, actor, 'reply_social_messages', { storeId: head.storeId });
  await socialRepo.setConversationStatus(tx, actor.orgId, head.id, input.done ? 'done' : 'open');
}

export async function discardDraft(tx: Tx, actor: Actor, input: { conversationId: string }): Promise<{ discarded: boolean }> {
  const head = await socialRepo.getConversation(tx, actor.orgId, input.conversationId);
  if (!head) throw gone(`social: conversation ${input.conversationId.slice(0, 40)} not in org`, 'conversation');
  await authorize(tx, actor, 'reply_social_messages', { storeId: head.storeId });
  const draft = await socialRepo.openDraft(tx, actor.orgId, head.id);
  if (!draft) return { discarded: false };
  const removed = await socialRepo.deleteDraft(tx, actor.orgId, draft.id);
  if (removed) {
    await auditLogRepo.append(tx, actor.orgId, {
      actorPersonId: actor.personId,
      action: 'social_message.discarded',
      storeId: head.storeId,
      entityId: draft.id,
      before: { conversation: head.id },
      after: null,
      source: 'web',
    });
  }
  return { discarded: removed };
}

/** Deletes messages older than the retention rule, and the conversations left empty. Admin only. `now` is injectable. */
export async function purgeOldMessages(tx: Tx, actor: Actor, now: Date = new Date()): Promise<{ messages: number; conversations: number; days: number }> {
  await authorize(tx, actor, 'manage_social_channels', {});
  const days = (await ruleValue(tx, actor.orgId, 'social.message_retention_days', toBusinessDate(now))).days();
  const cutoff = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
  const r = await socialRepo.purgeBefore(tx, actor.orgId, cutoff);
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'social_message.purged',
    storeId: null,
    entityId: actor.orgId,
    before: null,
    after: { days, messages: r.messages, conversations: r.conversations },
    source: 'web',
  });
  return { ...r, days };
}
