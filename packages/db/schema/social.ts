/**
 * T-654 S1 (migration 0293, docs/tasks/654-social-inbox-and-sold-out.md) - the Messenger inbox: the pages we answer for, the customers talking to them, and the messages.
 *
 *  - `social_channels`      one row per Facebook page we answer for, and the store it answers for. The page token, the app secret and the webhook verify token are stored
 *                           ENCRYPTED (the same AES-256-GCM scheme as `ai_provider_keys`, master key from the server env) and are never returned to a browser: the screen
 *                           shows "set / not set". `external_page_id` is unique per platform: it is how an incoming webhook finds its channel.
 *  - `social_conversations` one row per (channel, customer). The customer is Meta's page-scoped id (PSID), never a phone or a name we invented. `window_ends_at` is
 *                           the customer's last message + 24 hours: Meta lets us reply only inside it.
 *  - `social_messages`      what was said. Never edited. An 'ai_draft' is what the AI proposed; sending inserts a new 'out' row, so what the AI proposed and what was
 *                           sent are both kept. `external_message_id` is unique when present, so a webhook delivered twice stores one row.
 *
 * NOTE: ENABLE + FORCE ROW LEVEL SECURITY, the org-isolation policies, the CHECKs the builder cannot say (regex shapes, the window rule, the direction / kind / sender
 * pairs), the same-org composite FKs, the partial unique index on `external_message_id`, the column-level UPDATE grants, the absence of UPDATE on `social_messages` and the
 * SECURITY DEFINER `social_channel_directory()` (how an unauthenticated webhook finds its organisation with no secret in the result) are hand-added in migration 0293.
 */
import { sql } from 'drizzle-orm';
import { check, foreignKey, index, pgTable, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { organizations } from './organizations';
import { persons } from './persons';
import { stores } from './stores';

export const SOCIAL_PLATFORMS = ['facebook'] as const;
export type SocialPlatform = (typeof SOCIAL_PLATFORMS)[number];

export const SOCIAL_DRAFT_STATES = ['drafting', 'drafted', 'failed', 'hourly_limit', 'daily_limit'] as const;
export type SocialDraftState = (typeof SOCIAL_DRAFT_STATES)[number];
export const SOCIAL_SEND_STATUSES = ['pending', 'sent', 'failed'] as const;
export type SocialSendStatus = (typeof SOCIAL_SEND_STATUSES)[number];

export const socialChannels = pgTable(
  'social_channels',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    /** The store this page answers for. */
    storeId: uuid('store_id')
      .notNull()
      .references(() => stores.id, { onDelete: 'restrict' }),
    platform: text('platform', { enum: SOCIAL_PLATFORMS }).notNull(),
    externalPageId: text('external_page_id').notNull(),
    pageName: text('page_name').notNull(),
    /** `v1.<iv>.<tag>.<ciphertext>`. NEVER returned to a browser, logged, or put in an audit row. */
    pageTokenEnc: text('page_token_enc').notNull(),
    appSecretEnc: text('app_secret_enc').notNull(),
    verifyTokenEnc: text('verify_token_enc').notNull(),
    status: text('status', { enum: ['active', 'paused'] }).notNull().default('active'),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => persons.id, { onDelete: 'restrict' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedBy: uuid('updated_by').references(() => persons.id, { onDelete: 'restrict' }),
    updatedAt: timestamp('updated_at', { withTimezone: true }),
  },
  (t) => [
    unique('social_channels_org_id_unique').on(t.orgId, t.id),
    unique('social_channels_platform_page_unique').on(t.platform, t.externalPageId),
    index('social_channels_org_store_idx').on(t.orgId, t.storeId),
    check('social_channels_platform_check', sql`${t.platform} in ('facebook')`),
    check('social_channels_status_check', sql`${t.status} in ('active', 'paused')`),
    check('social_channels_page_id_check', sql`${t.externalPageId} ~ '^[0-9]{5,30}$'`),
    check('social_channels_page_name_check', sql`char_length(btrim(${t.pageName})) between 1 and 120`),
    check(
      'social_channels_secrets_check',
      sql`${t.pageTokenEnc} like 'v1.%' and ${t.appSecretEnc} like 'v1.%' and ${t.verifyTokenEnc} like 'v1.%' and char_length(${t.pageTokenEnc}) between 20 and 4000 and char_length(${t.appSecretEnc}) between 20 and 4000 and char_length(${t.verifyTokenEnc}) between 20 and 4000`,
    ),
    foreignKey({ columns: [t.orgId, t.storeId], foreignColumns: [stores.orgId, stores.id], name: 'social_channels_store_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.createdBy], foreignColumns: [persons.orgId, persons.id], name: 'social_channels_created_by_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.updatedBy], foreignColumns: [persons.orgId, persons.id], name: 'social_channels_updated_by_same_org_fk' }).onDelete('restrict'),
  ],
);

export const socialConversations = pgTable(
  'social_conversations',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    channelId: uuid('channel_id').notNull(),
    /** Meta's page-scoped user id. */
    externalUserId: text('external_user_id').notNull(),
    displayName: text('display_name'),
    lastInboundAt: timestamp('last_inbound_at', { withTimezone: true }).notNull(),
    /** last_inbound_at + 24 hours (CHECK): Meta lets a page reply only inside it. */
    windowEndsAt: timestamp('window_ends_at', { withTimezone: true }).notNull(),
    status: text('status', { enum: ['open', 'done'] }).notNull().default('open'),
    assignedPersonId: uuid('assigned_person_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }),
  },
  (t) => [
    unique('social_conversations_org_id_unique').on(t.orgId, t.id),
    unique('social_conversations_channel_user_unique').on(t.channelId, t.externalUserId),
    index('social_conversations_org_status_idx').on(t.orgId, t.status, t.lastInboundAt),
    check('social_conversations_status_check', sql`${t.status} in ('open', 'done')`),
    check('social_conversations_window_check', sql`${t.windowEndsAt} = ${t.lastInboundAt} + interval '24 hours'`),
    check('social_conversations_user_check', sql`char_length(${t.externalUserId}) between 1 and 80`),
    check('social_conversations_name_check', sql`${t.displayName} is null or char_length(${t.displayName}) <= 120`),
    foreignKey({ columns: [t.orgId, t.channelId], foreignColumns: [socialChannels.orgId, socialChannels.id], name: 'social_conversations_channel_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.assignedPersonId], foreignColumns: [persons.orgId, persons.id], name: 'social_conversations_assigned_same_org_fk' }).onDelete('restrict'),
  ],
);

export const socialMessages = pgTable(
  'social_messages',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    conversationId: uuid('conversation_id').notNull(),
    direction: text('direction', { enum: ['in', 'out'] }).notNull(),
    kind: text('kind', { enum: ['message', 'ai_draft'] }).notNull().default('message'),
    body: text('body').notNull(),
    /** Meta's message id (`mid`): unique when present, so a webhook retry stores one row. */
    externalMessageId: text('external_message_id'),
    sentByPersonId: uuid('sent_by_person_id'),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    /** A customer message: where its AI draft stands (null = nothing tried yet). Never set on any other row. */
    draftState: text('draft_state', { enum: SOCIAL_DRAFT_STATES }),
    /** A staff reply: pending (inserted BEFORE the Graph call, so a retry cannot double-send), sent, or failed. Never set on any other row. */
    sendStatus: text('send_status', { enum: SOCIAL_SEND_STATUSES }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('social_messages_conversation_idx').on(t.orgId, t.conversationId, t.createdAt),
    uniqueIndex('social_messages_external_unique').on(t.orgId, t.externalMessageId).where(sql`${t.externalMessageId} is not null`),
    check('social_messages_direction_check', sql`${t.direction} in ('in', 'out')`),
    check('social_messages_kind_check', sql`${t.kind} in ('message', 'ai_draft')`),
    check('social_messages_draft_state_check', sql`${t.draftState} is null or (${t.direction} = 'in' and ${t.draftState} in ('drafting', 'drafted', 'failed', 'hourly_limit', 'daily_limit'))`),
    check('social_messages_send_status_check', sql`${t.sendStatus} is null or (${t.direction} = 'out' and ${t.kind} = 'message' and ${t.sendStatus} in ('pending', 'sent', 'failed'))`),
    uniqueIndex('social_messages_one_pending_send_idx').on(t.orgId, t.conversationId).where(sql`${t.sendStatus} = 'pending'`),
    check('social_messages_body_check', sql`char_length(${t.body}) between 1 and 2000`),
    check(
      'social_messages_shape_check',
      sql`(${t.direction} = 'in' and ${t.kind} = 'message' and ${t.sentByPersonId} is null and ${t.sentAt} is null)
        or (${t.direction} = 'out' and ${t.kind} = 'ai_draft' and ${t.sentByPersonId} is null and ${t.sentAt} is null)
        or (${t.direction} = 'out' and ${t.kind} = 'message' and ${t.sentByPersonId} is not null and (((${t.sendStatus} = 'pending' or ${t.sendStatus} = 'failed') and ${t.sentAt} is null) or (${t.sendStatus} is distinct from 'pending' and ${t.sendStatus} is distinct from 'failed' and ${t.sentAt} is not null)))`,
    ),
    foreignKey({ columns: [t.orgId, t.conversationId], foreignColumns: [socialConversations.orgId, socialConversations.id], name: 'social_messages_conversation_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.sentByPersonId], foreignColumns: [persons.orgId, persons.id], name: 'social_messages_sent_by_same_org_fk' }).onDelete('restrict'),
  ],
);

export type SocialChannelRow = typeof socialChannels.$inferSelect;
export type SocialConversationRow = typeof socialConversations.$inferSelect;
export type SocialMessageRow = typeof socialMessages.$inferSelect;
