/**
 * The Messenger inbox: pages (channels), conversations and messages. T-654 S1 (docs/tasks/654-social-inbox-and-sold-out.md, migration 0296).
 *
 * SQL only, every read and write filtered by `org_id` (RLS backstops it). The domain (`packages/domain/src/social`) owns every rule, sentence, capability and audit row.
 * Nothing here authorizes.
 *
 * ⛔ A channel's secrets are never selected by a list or a getter. `listChannels` and `getChannel` name their columns and leave the three `*_enc` columns out;
 * `getChannelSecrets` is the ONE read of the ciphertexts, and only the domain (which holds the master key) opens them. Nothing here logs.
 * ⛔ `channelDirectory` is the ONE read that crosses organisations, through the SECURITY DEFINER `social_channel_directory()`: it returns no secret.
 */
import { and, asc, desc, eq, inArray, lt, sql } from 'drizzle-orm';
import { transaction, type Tx } from '../client';
import { socialChannels, socialConversations, socialMessages, type SocialPlatform } from '../../schema/social';
import { persons } from '../../schema/persons';
import { stores } from '../../schema/stores';
import { APP_ROLE } from '../rls/principal';
import * as auditLogRepo from './audit-log';
import { LIST_PAGE_SIZE, clampPage, searchCondition, type Paged } from './list-search';

/** The display name of the per-org "system" person the AI drafter runs as (ai_calls.person_id needs a real persons row). */
export const DRAFTER_SYSTEM_NAME = 'Messenger drafter (system)';

/**
 * The org's drafter person: an inactive NON-HUMAN person (kind 'terminal', no role, no credential: it appears in no staff list and can sign in nowhere), found by name and
 * created on first use under an advisory lock (the same shape as the POS usage pull's system author).
 */
export async function systemDrafterId(tx: Tx, orgId: string): Promise<string> {
  const find = async () => {
    const [found] = await tx
      .select({ id: persons.id })
      .from(persons)
      .where(and(eq(persons.orgId, orgId), eq(persons.displayName, DRAFTER_SYSTEM_NAME), eq(persons.kind, 'terminal')))
      .orderBy(asc(persons.createdAt), asc(persons.id))
      .limit(1);
    return found?.id;
  };
  const existing = await find();
  if (existing) return existing;
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`social_drafter_person:${orgId}`}, 0))`);
  const afterLock = await find();
  if (afterLock) return afterLock;
  const [row] = await tx
    .insert(persons)
    .values({ orgId, displayName: DRAFTER_SYSTEM_NAME, isActive: false, accountStatus: 'active', kind: 'terminal' })
    .returning({ id: persons.id });
  await auditLogRepo.appendSystem(tx, orgId, {
    action: 'social_channel.drafter_person_created',
    storeId: null,
    entityId: row!.id,
    before: null,
    after: { displayName: DRAFTER_SYSTEM_NAME, kind: 'terminal' },
    source: 'web',
  });
  return row!.id;
}

// -------------------------------------------------------------------------------------------------------------------
// Channels
// -------------------------------------------------------------------------------------------------------------------
export interface ChannelView {
  id: string;
  orgId: string;
  storeId: string;
  storeName: string;
  platform: SocialPlatform;
  externalPageId: string;
  pageName: string;
  status: 'active' | 'paused';
  createdAt: Date;
  updatedAt: Date | null;
}

const channelColumns = {
  id: socialChannels.id,
  orgId: socialChannels.orgId,
  storeId: socialChannels.storeId,
  storeName: stores.name,
  platform: socialChannels.platform,
  externalPageId: socialChannels.externalPageId,
  pageName: socialChannels.pageName,
  status: socialChannels.status,
  createdAt: socialChannels.createdAt,
  updatedAt: socialChannels.updatedAt,
};

/** Every channel of the org WITHOUT its secrets. */
export async function listChannels(tx: Tx, orgId: string): Promise<ChannelView[]> {
  return tx
    .select(channelColumns)
    .from(socialChannels)
    .innerJoin(stores, eq(stores.id, socialChannels.storeId))
    .where(eq(socialChannels.orgId, orgId))
    .orderBy(asc(stores.name), asc(socialChannels.pageName));
}

export async function getChannel(tx: Tx, orgId: string, channelId: string): Promise<ChannelView | null> {
  const [row] = await tx
    .select(channelColumns)
    .from(socialChannels)
    .innerJoin(stores, eq(stores.id, socialChannels.storeId))
    .where(and(eq(socialChannels.orgId, orgId), eq(socialChannels.id, channelId)));
  return row ?? null;
}

/** Which secrets are set (all three always are once a channel exists); a channel row cannot exist without them (NOT NULL + CHECK). */
export interface ChannelSecrets {
  pageTokenEnc: string;
  appSecretEnc: string;
  verifyTokenEnc: string;
}

/** The ONE read of the ciphertexts. The caller decrypts them in memory and never returns them. */
export async function getChannelSecrets(tx: Tx, orgId: string, channelId: string): Promise<ChannelSecrets | null> {
  const [row] = await tx
    .select({ pageTokenEnc: socialChannels.pageTokenEnc, appSecretEnc: socialChannels.appSecretEnc, verifyTokenEnc: socialChannels.verifyTokenEnc })
    .from(socialChannels)
    .where(and(eq(socialChannels.orgId, orgId), eq(socialChannels.id, channelId)));
  return row ?? null;
}

/** The oldest ACTIVE channel of the org (ties by id): the one whose app secret and verify token a further page copies (T-665 S0). Names only; no ciphertext is read here. */
export async function oldestActiveChannel(tx: Tx, orgId: string): Promise<{ id: string; pageName: string } | null> {
  const [row] = await tx
    .select({ id: socialChannels.id, pageName: socialChannels.pageName })
    .from(socialChannels)
    .where(and(eq(socialChannels.orgId, orgId), eq(socialChannels.status, 'active')))
    .orderBy(asc(socialChannels.createdAt), asc(socialChannels.id))
    .limit(1);
  return row ?? null;
}

export async function storeInOrg(tx: Tx, orgId: string, storeId: string): Promise<{ id: string; name: string } | null> {
  const [row] = await tx.select({ id: stores.id, name: stores.name }).from(stores).where(and(eq(stores.orgId, orgId), eq(stores.id, storeId)));
  return row ?? null;
}

export async function insertChannel(
  tx: Tx,
  input: { id?: string; orgId: string; storeId: string; platform: SocialPlatform; externalPageId: string; pageName: string; pageTokenEnc: string; appSecretEnc: string; verifyTokenEnc: string; createdBy: string },
): Promise<{ id: string }> {
  const [row] = await tx.insert(socialChannels).values(input).returning({ id: socialChannels.id });
  return { id: row!.id };
}

export async function updateChannel(
  tx: Tx,
  orgId: string,
  channelId: string,
  patch: { pageName?: string; pageTokenEnc?: string; appSecretEnc?: string; verifyTokenEnc?: string; status?: 'active' | 'paused' },
  updatedBy: string,
): Promise<void> {
  await tx
    .update(socialChannels)
    .set({ ...patch, updatedBy, updatedAt: sql`now()` })
    .where(and(eq(socialChannels.orgId, orgId), eq(socialChannels.id, channelId)));
}

/** True when a page id of this platform is already connected (to any organisation: the page id is unique per platform). Reads only this org's rows under RLS. */
export async function pageIdTaken(tx: Tx, platform: SocialPlatform, externalPageId: string): Promise<boolean> {
  const rows = await tx.execute(sql`select 1 from social_channel_directory() d where d.platform = ${platform} and d.external_page_id = ${externalPageId} limit 1`);
  return rows.length > 0;
}

export interface DirectoryRow {
  channelId: string;
  orgId: string;
  platform: SocialPlatform;
  externalPageId: string;
  status: 'active' | 'paused';
}

/**
 * Every channel of every organisation with NO secret: how an unauthenticated webhook finds its organisation. Opens its own transaction as the app role with no
 * organisation set (the definer function does not need one). ⛔ Used by the webhook door only.
 */
export async function channelDirectory(): Promise<DirectoryRow[]> {
  return transaction(async (tx) => {
    await tx.execute(sql`select set_config('role', ${APP_ROLE}, true)`);
    const rows = await tx.execute(sql`select channel_id, org_id, platform, external_page_id, status from social_channel_directory()`);
    return (rows as unknown as { channel_id: string; org_id: string; platform: SocialPlatform; external_page_id: string; status: 'active' | 'paused' }[]).map((r) => ({
      channelId: r.channel_id,
      orgId: r.org_id,
      platform: r.platform,
      externalPageId: r.external_page_id,
      status: r.status,
    }));
  });
}

export interface WebhookSecretRow {
  channelId: string;
  orgId: string;
  appSecretEnc: string;
  verifyTokenEnc: string;
}

/**
 * The app-secret and verify-token ciphertexts of the given channels, read in ONE transaction (the organisation setting is switched inside it, so each organisation's rows are read
 * under its own row level security): the webhook no longer opens one transaction per connected page for every delivery. ⛔ Webhook door only; the caller decrypts in memory.
 */
export async function webhookSecrets(channels: readonly { orgId: string; channelId: string }[]): Promise<WebhookSecretRow[]> {
  if (channels.length === 0) return [];
  const byOrg = new Map<string, string[]>();
  for (const c of channels) byOrg.set(c.orgId, [...(byOrg.get(c.orgId) ?? []), c.channelId]);
  return transaction(async (tx) => {
    await tx.execute(sql`select set_config('role', ${APP_ROLE}, true), set_config('app.principal_kind', 'system', true)`);
    const out: WebhookSecretRow[] = [];
    for (const [orgId, ids] of byOrg) {
      await tx.execute(sql`select set_config('app.org_id', ${orgId}, true)`);
      const rows = await tx
        .select({ channelId: socialChannels.id, orgId: socialChannels.orgId, appSecretEnc: socialChannels.appSecretEnc, verifyTokenEnc: socialChannels.verifyTokenEnc })
        .from(socialChannels)
        .where(and(eq(socialChannels.orgId, orgId), inArray(socialChannels.id, ids)));
      out.push(...rows);
    }
    return out;
  });
}

// -------------------------------------------------------------------------------------------------------------------
// Conversations and messages
// -------------------------------------------------------------------------------------------------------------------
/** Inserts the customer's first message's conversation, or reopens and moves the window of the existing one. The window is the LATEST inbound + 24 hours, never earlier than it was. */
export async function upsertConversationInbound(
  tx: Tx,
  input: { orgId: string; channelId: string; externalUserId: string; at: Date },
): Promise<{ id: string }> {
  const rows = await tx.execute(sql`
    insert into social_conversations (org_id, channel_id, external_user_id, last_inbound_at, window_ends_at)
    values (${input.orgId}, ${input.channelId}, ${input.externalUserId}, ${input.at.toISOString()}::timestamptz, ${input.at.toISOString()}::timestamptz + interval '24 hours')
    on conflict (channel_id, external_user_id) do update set
      last_inbound_at = greatest(social_conversations.last_inbound_at, excluded.last_inbound_at),
      window_ends_at = greatest(social_conversations.last_inbound_at, excluded.last_inbound_at) + interval '24 hours',
      status = 'open',
      updated_at = now()
    returning id`);
  return { id: (rows[0] as { id: string }).id };
}

export async function messageByExternalId(tx: Tx, orgId: string, externalMessageId: string): Promise<{ id: string } | null> {
  const [row] = await tx
    .select({ id: socialMessages.id })
    .from(socialMessages)
    .where(and(eq(socialMessages.orgId, orgId), eq(socialMessages.externalMessageId, externalMessageId)));
  return row ?? null;
}

/** An inbound message. `inserted` is false when the same Meta message id was already stored (a webhook delivered twice): nothing is written then. */
export async function insertInboundMessage(
  tx: Tx,
  input: { orgId: string; conversationId: string; body: string; externalMessageId: string | null; at: Date },
): Promise<{ inserted: boolean; id: string | null }> {
  const rows = await tx.execute(sql`
    insert into social_messages (org_id, conversation_id, direction, kind, body, external_message_id, created_at)
    values (${input.orgId}, ${input.conversationId}, 'in', 'message', ${input.body}, ${input.externalMessageId}, ${input.at.toISOString()}::timestamptz)
    on conflict (org_id, external_message_id) where external_message_id is not null do nothing
    returning id`);
  const row = rows[0] as { id: string } | undefined;
  return { inserted: row !== undefined, id: row?.id ?? null };
}

export async function insertDraft(tx: Tx, input: { orgId: string; conversationId: string; body: string }): Promise<{ id: string }> {
  const [row] = await tx
    .insert(socialMessages)
    .values({ orgId: input.orgId, conversationId: input.conversationId, direction: 'out', kind: 'ai_draft', body: input.body })
    .returning({ id: socialMessages.id });
  return { id: row!.id };
}

/** True while a staff reply of this conversation is pending (inserted, Meta not yet answered or not yet confirmed in our database). */
export async function pendingSendExists(tx: Tx, orgId: string, conversationId: string): Promise<boolean> {
  const rows = await tx.execute(sql`select 1 from social_messages where org_id = ${orgId} and conversation_id = ${conversationId} and send_status = 'pending' limit 1`);
  return rows.length > 0;
}

/**
 * The pending 'out' row, inserted BEFORE the Graph call. The partial unique index `social_messages_one_pending_send_idx` makes a second pending reply of the same conversation
 * impossible: returns null when one already exists (a second Send while one is in flight, or a retry after a failed confirmation write).
 */
export async function insertPendingSend(
  tx: Tx,
  input: { orgId: string; conversationId: string; body: string; sentByPersonId: string },
): Promise<{ id: string } | null> {
  const rows = await tx.execute(sql`
    insert into social_messages (org_id, conversation_id, direction, kind, body, sent_by_person_id, send_status)
    values (${input.orgId}, ${input.conversationId}, 'out', 'message', ${input.body}, ${input.sentByPersonId}, 'pending')
    on conflict (org_id, conversation_id) where send_status = 'pending' do nothing
    returning id`);
  const row = rows[0] as { id: string } | undefined;
  return row ? { id: row.id } : null;
}

export async function markSendSent(tx: Tx, orgId: string, messageId: string, externalMessageId: string | null, sentAt: Date): Promise<boolean> {
  const rows = await tx.execute(sql`
    update social_messages set send_status = 'sent', external_message_id = ${externalMessageId}, sent_at = ${sentAt.toISOString()}::timestamptz
    where org_id = ${orgId} and id = ${messageId} and send_status = 'pending' returning id`);
  return rows.length > 0;
}

export async function markSendFailed(tx: Tx, orgId: string, messageId: string): Promise<void> {
  await tx.execute(sql`update social_messages set send_status = 'failed' where org_id = ${orgId} and id = ${messageId} and send_status = 'pending'`);
}

/** A pending reply is only settled by hand once it is older than this: a younger one may still be on its way to Facebook. Judged in SQL with now(), never the app clock. */
export const PENDING_SETTLE_AFTER_SECONDS = 60;

/** The pending send of a conversation, if any. `settleable` is true once the row is older than 60 seconds (by the database clock): a younger one may still be in flight. */
export async function pendingSend(tx: Tx, orgId: string, conversationId: string): Promise<{ id: string; settleable: boolean } | null> {
  const rows = await tx.execute(sql`
    select id, created_at <= now() - make_interval(secs => ${PENDING_SETTLE_AFTER_SECONDS}) as settleable
    from social_messages where org_id = ${orgId} and conversation_id = ${conversationId} and direction = 'out' and send_status = 'pending' limit 1`);
  const row = rows[0] as { id: string; settleable: boolean } | undefined;
  return row ? { id: row.id, settleable: row.settleable === true } : null;
}

/** Marks a stuck pending send as the person decided: 'sent' (it reached Facebook) or 'failed' (it did not). False when it was no longer pending, or is not yet 60 seconds old (checked here too, in SQL). */
export async function resolvePending(tx: Tx, orgId: string, messageId: string, outcome: 'sent' | 'failed', at: Date): Promise<boolean> {
  const aged = sql`created_at <= now() - make_interval(secs => ${PENDING_SETTLE_AFTER_SECONDS})`;
  const rows =
    outcome === 'sent'
      ? await tx.execute(sql`update social_messages set send_status = 'sent', sent_at = ${at.toISOString()}::timestamptz where org_id = ${orgId} and id = ${messageId} and send_status = 'pending' and ${aged} returning id`)
      : await tx.execute(sql`update social_messages set send_status = 'failed' where org_id = ${orgId} and id = ${messageId} and send_status = 'pending' and ${aged} returning id`);
  return rows.length > 0;
}

/** Atomically claims the latest customer message for drafting: only when it has no draft state yet. Null when it was already claimed (a draft made, tried or refused for a limit). */
export async function claimLatestInboundForDraft(tx: Tx, orgId: string, conversationId: string): Promise<{ id: string } | null> {
  const rows = await tx.execute(sql`
    update social_messages set draft_state = 'drafting'
    where org_id = ${orgId} and id = (
      select m.id from social_messages m where m.org_id = ${orgId} and m.conversation_id = ${conversationId} and m.direction = 'in' order by m.created_at desc, m.id desc limit 1
    ) and draft_state is null returning id`);
  const row = rows[0] as { id: string } | undefined;
  return row ? { id: row.id } : null;
}

export async function setDraftState(tx: Tx, orgId: string, messageId: string, state: 'drafted' | 'failed' | 'hourly_limit' | 'daily_limit'): Promise<void> {
  await tx.execute(sql`update social_messages set draft_state = ${state} where org_id = ${orgId} and id = ${messageId}`);
}

/**
 * The draft ATTEMPTS already made: customer messages whose draft_state is drafting, drafted or failed, in this conversation in the last hour and on this channel in the last 24 hours.
 * Counted by attempt (a model call was made or started), not by stored ai_draft rows, so a superseded, failed or empty call still spends the cap. The message being claimed right now
 * (`exceptMessageId`, already 'drafting') is not counted against itself; a message refused for a limit never called the model and is not counted.
 */
export async function recentDraftCounts(tx: Tx, orgId: string, conversationId: string, channelId: string, now: Date, exceptMessageId: string): Promise<{ conversationLastHour: number; channelLastDay: number }> {
  const iso = now.toISOString();
  const rows = await tx.execute(sql`
    select count(*) filter (where m.conversation_id = ${conversationId} and m.created_at > ${iso}::timestamptz - interval '1 hour')::int as hour_n,
           count(*)::int as day_n
    from social_messages m join social_conversations c on c.id = m.conversation_id and c.org_id = m.org_id
    where m.org_id = ${orgId} and m.direction = 'in' and m.draft_state in ('drafting', 'drafted', 'failed') and m.id <> ${exceptMessageId}
      and c.channel_id = ${channelId} and m.created_at > ${iso}::timestamptz - interval '24 hours'`);
  const r = rows[0] as { hour_n: number; day_n: number };
  return { conversationLastHour: Number(r.hour_n), channelLastDay: Number(r.day_n) };
}

/** Why the newest customer message has no AI draft, when a limit was the reason; null otherwise. */
export async function latestInboundLimitState(tx: Tx, orgId: string, conversationId: string): Promise<'hourly_limit' | 'daily_limit' | null> {
  const rows = await tx.execute(sql`
    select draft_state from social_messages where org_id = ${orgId} and conversation_id = ${conversationId} and direction = 'in' order by created_at desc, id desc limit 1`);
  const s = (rows[0] as { draft_state: string | null } | undefined)?.draft_state ?? null;
  return s === 'hourly_limit' || s === 'daily_limit' ? s : null;
}

export interface ConversationRow {
  id: string;
  orgId: string;
  channelId: string;
  storeId: string;
  storeName: string;
  pageName: string;
  externalUserId: string;
  displayName: string | null;
  lastInboundAt: Date;
  windowEndsAt: Date;
  status: 'open' | 'done';
  lastBody: string | null;
  lastDirection: 'in' | 'out' | null;
}

/** Conversations of the given stores (null = every store of the org), newest customer message first. The last message is the last real message (not a draft). */
export interface ConversationsFilter {
  status: 'open' | 'done' | 'all';
  /** Newest-customer-message range as instants (`fromAt` included, `toAt` excluded). Applies to the finished (`done`) conversations only: an open one is waiting for an answer and never hides. */
  fromAt?: Date;
  toAt?: Date;
  /** The customer's name (every word, case-insensitive). */
  q?: string;
  page?: number;
}

/**
 * T-737 S4: one page (50) of the conversations of the given stores (null = every store of the org). Open ones always show (no range), finished ones take the range
 * (social_conversations_org_status_idx: org, status, last_inbound_at). The old silent `limit 200` is gone.
 */
export async function listConversations(tx: Tx, orgId: string, storeIds: readonly string[] | null, f: ConversationsFilter): Promise<Paged<ConversationRow>> {
  if (storeIds !== null && storeIds.length === 0) return { rows: [], total: 0, page: 1, pageSize: LIST_PAGE_SIZE };
  const { status } = f;
  const name = searchCondition(f.q ?? '', [sql`lower(c.display_name)`]);
  // An open conversation never hides, so the range only binds finished ones: `done` is a plain range (the index serves it), `open` none, `all` the OR.
  const range = (at: Date | undefined, op: '>=' | '<') => {
    if (!at || status === 'open') return sql``;
    const bound = sql`c.last_inbound_at ${sql.raw(op)} ${at.toISOString()}::timestamptz`;
    return status === 'done' ? sql`and ${bound}` : sql`and (c.status = 'open' or ${bound})`;
  };
  const where = sql`c.org_id = ${orgId}
      ${storeIds === null ? sql`` : sql`and ch.store_id in (${sql.join(storeIds.map((id) => sql`${id}`), sql`, `)})`}
      ${status === 'all' ? sql`` : sql`and c.status = ${status}`}
      ${range(f.fromAt, '>=')}
      ${range(f.toAt, '<')}
      ${name ? sql`and ${name}` : sql``}`;
  const [cnt] = (await tx.execute(sql`select count(*)::int as n from social_conversations c join social_channels ch on ch.id = c.channel_id and ch.org_id = c.org_id where ${where}`)) as unknown as { n: number }[];
  const total = Number(cnt?.n ?? 0);
  const page = clampPage(f.page ?? 1, total);
  const rows = await tx.execute(sql`
    select c.id, c.org_id, c.channel_id, ch.store_id, s.name as store_name, ch.page_name, c.external_user_id, c.display_name,
           c.last_inbound_at, c.window_ends_at, c.status, lm.body as last_body, lm.direction as last_direction
    from social_conversations c
    join social_channels ch on ch.id = c.channel_id and ch.org_id = c.org_id
    join stores s on s.id = ch.store_id
    left join lateral (
      select m.body, m.direction from social_messages m
      where m.conversation_id = c.id and m.org_id = c.org_id and m.kind = 'message' and (m.send_status is null or m.send_status = 'sent')
      order by m.created_at desc, m.id desc limit 1
    ) lm on true
    where ${where}
    order by c.last_inbound_at desc, c.id desc
    limit ${LIST_PAGE_SIZE} offset ${(page - 1) * LIST_PAGE_SIZE}`);
  const mapped = (rows as unknown as Record<string, unknown>[]).map((r) => ({
    id: r.id as string,
    orgId: r.org_id as string,
    channelId: r.channel_id as string,
    storeId: r.store_id as string,
    storeName: r.store_name as string,
    pageName: r.page_name as string,
    externalUserId: r.external_user_id as string,
    displayName: (r.display_name as string | null) ?? null,
    lastInboundAt: new Date(r.last_inbound_at as string | Date),
    windowEndsAt: new Date(r.window_ends_at as string | Date),
    status: r.status as 'open' | 'done',
    lastBody: (r.last_body as string | null) ?? null,
    lastDirection: (r.last_direction as 'in' | 'out' | null) ?? null,
  }));
  return { rows: mapped, total, page, pageSize: LIST_PAGE_SIZE };
}

/**
 * T-665 S0b: the inbox pulse for the given stores: the newest customer message time over ALL their conversations, and how many OPEN conversations wait for an answer (the last real
 * message is the customer's). Counts and a time only; no message text.
 */
export async function inboxPulse(tx: Tx, orgId: string, storeIds: readonly string[]): Promise<{ latestInboundAt: Date | null; unanswered: number }> {
  if (storeIds.length === 0) return { latestInboundAt: null, unanswered: 0 };
  const stores = sql.join(storeIds.map((id) => sql`${id}`), sql`, `);
  // the newest customer-message time over ALL the stores' conversations: conversation rows only, never the message history
  const latestRows = await tx.execute(sql`
    select max(c.last_inbound_at) as latest
    from social_conversations c
    join social_channels ch on ch.id = c.channel_id and ch.org_id = c.org_id
    where c.org_id = ${orgId} and ch.store_id in (${stores})`);
  // the lateral look at the last real message runs for OPEN conversations only; a done one is never counted
  const waitingRows = await tx.execute(sql`
    select count(*) filter (where coalesce(lm.direction, 'in') = 'in')::int as unanswered
    from social_conversations c
    join social_channels ch on ch.id = c.channel_id and ch.org_id = c.org_id
    left join lateral (
      select m.direction from social_messages m
      where m.conversation_id = c.id and m.org_id = c.org_id and m.kind = 'message' and (m.send_status is null or m.send_status = 'sent')
      order by m.created_at desc, m.id desc limit 1
    ) lm on true
    where c.org_id = ${orgId} and c.status = 'open' and ch.store_id in (${stores})`);
  const latest = (latestRows[0] as { latest: string | Date | null } | undefined)?.latest;
  const waiting = (waitingRows[0] as { unanswered: number | string } | undefined)?.unanswered;
  return { latestInboundAt: latest ? new Date(latest) : null, unanswered: Number(waiting ?? 0) };
}

export interface ConversationHead {
  id: string;
  orgId: string;
  channelId: string;
  storeId: string;
  storeName: string;
  pageName: string;
  channelStatus: 'active' | 'paused';
  externalUserId: string;
  displayName: string | null;
  lastInboundAt: Date;
  windowEndsAt: Date;
  status: 'open' | 'done';
}

export async function getConversation(tx: Tx, orgId: string, conversationId: string): Promise<ConversationHead | null> {
  const [row] = await tx
    .select({
      id: socialConversations.id,
      orgId: socialConversations.orgId,
      channelId: socialConversations.channelId,
      storeId: socialChannels.storeId,
      storeName: stores.name,
      pageName: socialChannels.pageName,
      channelStatus: socialChannels.status,
      externalUserId: socialConversations.externalUserId,
      displayName: socialConversations.displayName,
      lastInboundAt: socialConversations.lastInboundAt,
      windowEndsAt: socialConversations.windowEndsAt,
      status: socialConversations.status,
    })
    .from(socialConversations)
    .innerJoin(socialChannels, eq(socialChannels.id, socialConversations.channelId))
    .innerJoin(stores, eq(stores.id, socialChannels.storeId))
    .where(and(eq(socialConversations.orgId, orgId), eq(socialConversations.id, conversationId)));
  return row ?? null;
}

export interface MessageRow {
  id: string;
  direction: 'in' | 'out';
  kind: 'message' | 'ai_draft';
  body: string;
  sentByName: string | null;
  sentAt: Date | null;
  /** For a staff reply: pending (not yet confirmed by Meta), or sent. A failed one is never listed. */
  sendStatus: 'pending' | 'sent' | null;
  createdAt: Date;
}

export async function listMessages(tx: Tx, orgId: string, conversationId: string): Promise<MessageRow[]> {
  return tx
    .select({
      id: socialMessages.id,
      direction: socialMessages.direction,
      kind: socialMessages.kind,
      body: socialMessages.body,
      sentByName: persons.displayName,
      sentAt: socialMessages.sentAt,
      sendStatus: socialMessages.sendStatus,
      createdAt: socialMessages.createdAt,
    })
    .from(socialMessages)
    .leftJoin(persons, eq(persons.id, socialMessages.sentByPersonId))
    .where(and(eq(socialMessages.orgId, orgId), eq(socialMessages.conversationId, conversationId), sql`${socialMessages.sendStatus} is distinct from 'failed'`))
    .orderBy(asc(socialMessages.createdAt), asc(socialMessages.id))
    .limit(500)
    .then((rows) => rows.map((r) => ({ ...r, sendStatus: r.sendStatus === 'failed' ? null : r.sendStatus })));
}

/** The newest AI draft that no later real reply from us follows, or null. */
export async function openDraft(tx: Tx, orgId: string, conversationId: string): Promise<{ id: string; body: string } | null> {
  const rows = await tx.execute(sql`
    select d.id, d.body from social_messages d
    where d.org_id = ${orgId} and d.conversation_id = ${conversationId} and d.kind = 'ai_draft'
      and not exists (select 1 from social_messages r where r.conversation_id = d.conversation_id and r.org_id = d.org_id and r.direction = 'out' and r.kind = 'message' and (r.send_status is null or r.send_status = 'sent') and (r.created_at, r.id) > (d.created_at, d.id))
    order by d.created_at desc, d.id desc limit 1`);
  const row = rows[0] as { id: string; body: string } | undefined;
  return row ?? null;
}

export async function setConversationStatus(tx: Tx, orgId: string, conversationId: string, status: 'open' | 'done'): Promise<void> {
  await tx
    .update(socialConversations)
    .set({ status, updatedAt: sql`now()` })
    .where(and(eq(socialConversations.orgId, orgId), eq(socialConversations.id, conversationId)));
}

/** Messages (and so the drafts) older than the cutoff, then conversations left with no message and no customer message newer than the cutoff. Returns the counts. */
export async function purgeBefore(tx: Tx, orgId: string, cutoff: Date): Promise<{ messages: number; conversations: number }> {
  const gone = await tx
    .delete(socialMessages)
    .where(and(eq(socialMessages.orgId, orgId), lt(socialMessages.createdAt, cutoff)))
    .returning({ id: socialMessages.id });
  const empty = await tx.execute(sql`
    delete from social_conversations c
    where c.org_id = ${orgId} and c.last_inbound_at < ${cutoff.toISOString()}::timestamptz
      and not exists (select 1 from social_messages m where m.conversation_id = c.id and m.org_id = c.org_id)
    returning c.id`);
  return { messages: gone.length, conversations: empty.length };
}


/** What the drafter may tell a customer about the store: name, address, phone, time zone. Nothing financial. */
export async function storeProfile(tx: Tx, orgId: string, storeId: string): Promise<{ name: string; address: string | null; contactNumber: string | null; timezone: string } | null> {
  const [row] = await tx
    .select({ name: stores.name, address: stores.address, contactNumber: stores.contactNumber, timezone: stores.timezone })
    .from(stores)
    .where(and(eq(stores.orgId, orgId), eq(stores.id, storeId)));
  return row ?? null;
}

/** The newest customer message of a conversation: its id and when it was stored (the drafter drops its draft when a newer one arrived while it was thinking). */
export async function latestInbound(tx: Tx, orgId: string, conversationId: string): Promise<{ id: string } | null> {
  const [row] = await tx
    .select({ id: socialMessages.id })
    .from(socialMessages)
    .where(and(eq(socialMessages.orgId, orgId), eq(socialMessages.conversationId, conversationId), eq(socialMessages.direction, 'in')))
    .orderBy(desc(socialMessages.createdAt), desc(socialMessages.id))
    .limit(1);
  return row ?? null;
}

/** The last `limit` real messages of a conversation, oldest first (for the drafter's transcript). */
export async function recentMessages(tx: Tx, orgId: string, conversationId: string, limit: number): Promise<{ direction: 'in' | 'out'; body: string }[]> {
  const rows = await tx
    .select({ direction: socialMessages.direction, body: socialMessages.body })
    .from(socialMessages)
    .where(and(eq(socialMessages.orgId, orgId), eq(socialMessages.conversationId, conversationId), eq(socialMessages.kind, 'message'), sql`(${socialMessages.sendStatus} is null or ${socialMessages.sendStatus} = 'sent')`))
    .orderBy(desc(socialMessages.createdAt), desc(socialMessages.id))
    .limit(limit);
  return rows.reverse();
}

export async function deleteDraft(tx: Tx, orgId: string, draftId: string): Promise<boolean> {
  const rows = await tx
    .delete(socialMessages)
    .where(and(eq(socialMessages.orgId, orgId), eq(socialMessages.id, draftId), eq(socialMessages.kind, 'ai_draft')))
    .returning({ id: socialMessages.id });
  return rows.length > 0;
}
