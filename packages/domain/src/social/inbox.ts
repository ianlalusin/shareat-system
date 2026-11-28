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
import { sendMessengerText } from './meta';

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
export async function listInbox(tx: Tx, actor: Actor, opts: { status?: 'open' | 'done' | 'all'; now?: Date } = {}): Promise<InboxRow[]> {
  const stores = await repliableStores(tx, actor);
  const now = opts.now ?? new Date();
  const rows = await socialRepo.listConversations(tx, actor.orgId, stores, opts.status ?? 'open');
  return rows.map((r) => ({ ...r, ...windowState(r.windowEndsAt, now) }));
}

export interface ConversationView {
  readonly head: socialRepo.ConversationHead;
  readonly messages: socialRepo.MessageRow[];
  readonly draft: { id: string; body: string } | null;
  readonly windowOpen: boolean;
  readonly msLeft: number;
  /** Why Send is disabled, as a sentence; null when it is not. */
  readonly sendBlockedReason: string | null;
}

export const WINDOW_CLOSED_SENTENCE = 'The 24-hour reply window has closed: Facebook only lets the page answer within 24 hours of the customer\'s last message, so this reply cannot be sent.';
const PAUSED_SENTENCE = 'This page is paused, so replies are switched off. An admin can resume it in Settings > Inbox pages.';

export async function getConversationView(tx: Tx, actor: Actor, conversationId: string, now: Date = new Date()): Promise<ConversationView> {
  const head = await socialRepo.getConversation(tx, actor.orgId, conversationId);
  if (!head) throw gone(`social: conversation ${conversationId.slice(0, 40)} not in org`, 'conversation');
  // the store comes from the conversation's own channel, never from the request
  await authorize(tx, actor, 'reply_social_messages', { storeId: head.storeId });
  const [messages, draft] = await Promise.all([socialRepo.listMessages(tx, actor.orgId, head.id), socialRepo.openDraft(tx, actor.orgId, head.id)]);
  const w = windowState(head.windowEndsAt, now);
  return {
    head,
    messages,
    draft,
    ...w,
    sendBlockedReason: head.channelStatus !== 'active' ? PAUSED_SENTENCE : w.windowOpen ? null : WINDOW_CLOSED_SENTENCE,
  };
}

export interface SendDeps extends HubDeps {
  readonly now?: () => Date;
}

/** Sends a reply as the page and stores it as sent. Returns the stored message id. */
export async function sendReply(run: TxRunner, actor: Actor, input: { conversationId: string; body: string }, deps: SendDeps = {}): Promise<{ messageId: string }> {
  const now = deps.now ?? (() => new Date());
  // 1. decide, in one transaction that is closed before the network is touched
  const plan = await run(async (tx) => {
    const head = await socialRepo.getConversation(tx, actor.orgId, input.conversationId);
    if (!head) throw gone(`social: conversation ${input.conversationId.slice(0, 40)} not in org`, 'conversation');
    await authorize(tx, actor, 'reply_social_messages', { storeId: head.storeId });
    const body = assertFieldRules(SOCIAL_REPLY_RULES, { body: input.body }).body ?? '';
    if (head.channelStatus !== 'active') throw refuse('social: the channel is paused', PAUSED_SENTENCE);
    if (!windowState(head.windowEndsAt, now()).windowOpen) throw refuse('social: the 24-hour window has closed', WINDOW_CLOSED_SENTENCE);
    const secrets = await openChannelSecrets(tx, actor.orgId, head.channelId, deps);
    if (!secrets) throw refuse('social: the page token cannot be opened', 'This page cannot send right now: its token is missing or cannot be opened. An admin can paste it again in Settings > Inbox pages.');
    return { head, body, pageToken: secrets.pageToken };
  });
  // 2. the network, with no transaction open
  const sent = await sendMessengerText(deps.http ?? fetchHttpClient, { pageToken: plan.pageToken, psid: plan.head.externalUserId, text: plan.body });
  if (!sent.ok) throw refuse('social: the Graph API refused the send', sent.reason);
  // 3. store it
  return run(async (tx) => {
    await authorize(tx, actor, 'reply_social_messages', { storeId: plan.head.storeId });
    const saved = await socialRepo.insertSentMessage(tx, {
      orgId: actor.orgId,
      conversationId: plan.head.id,
      body: plan.body,
      externalMessageId: sent.messageId,
      sentByPersonId: actor.personId,
      sentAt: now(),
    });
    await auditLogRepo.append(tx, actor.orgId, {
      actorPersonId: actor.personId,
      action: 'social_message.sent',
      storeId: plan.head.storeId,
      entityId: saved.id,
      before: null,
      after: { conversation: plan.head.id, length: plan.body.length },
      source: 'web',
    });
    return { messageId: saved.id };
  });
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
