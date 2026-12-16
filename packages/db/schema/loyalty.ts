/**
 * T-734 (migration 0333) - loyalty (Sharelebrator) in v2: members, rewards, the points ledger, held codes and the card linked to a bill.
 * docs/tasks/734-loyalty-c8.md.
 *
 * ## The balance is never a column (ruling 5, DEF-075)
 * A member's balance is SUM(loyalty_ledger.points). Held points are the live rows of `loyalty_redemptions` (held and not expired, or applied and not yet paid). v1's `pointsBalance`,
 * `pointsReserved` and `claimsByStore` counters are not copied.
 *
 * NOTE: hand-added in migration 0333 - ENABLE + FORCE RLS and the org policies, the partial unique index loyalty_redemptions_live_code_key (a live code is unique per organisation),
 * the CHECKs the builder cannot say with the rest (sign per ledger kind, shape per redemption status), the append-only trigger on loyalty_ledger, the grants, and the owner backfill
 * for adjust_loyalty_points. A member's phone is NOT here: it lives in person_identities (kind phone), unique across the system by (kind, lower(trim(value))).
 * session_id / receipt_id on the ledger, redemptions and links carry NO foreign key: table sessions and receipts are purged at cutover while loyalty is kept (ruling 17).
 */
import { sql } from 'drizzle-orm';
import { boolean, check, date, foreignKey, index, integer, numeric, pgTable, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { organizations } from './organizations';
import { persons } from './persons';
import { stores } from './stores';

export const LOYALTY_MEMBER_STATUSES = ['active', 'deleted'] as const;
export type LoyaltyMemberStatus = (typeof LOYALTY_MEMBER_STATUSES)[number];
export const LOYALTY_MEMBER_SOURCES = ['app', 'cashier', 'v1_replay', 'v1_legacy_unclaimed'] as const;
export type LoyaltyMemberSource = (typeof LOYALTY_MEMBER_SOURCES)[number];
export const LOYALTY_REWARD_KINDS = ['fixed', 'percent'] as const;
export type LoyaltyRewardKind = (typeof LOYALTY_REWARD_KINDS)[number];
export const LOYALTY_LEDGER_KINDS = ['earn', 'redeem', 'reverse_earn', 'return_redeem', 'adjust', 'transfer_in', 'transfer_out', 'v1_opening', 'v1_sync'] as const;
export type LoyaltyLedgerKind = (typeof LOYALTY_LEDGER_KINDS)[number];
export const LOYALTY_REDEMPTION_STATUSES = ['held', 'applied', 'released', 'cancelled'] as const;
export type LoyaltyRedemptionStatus = (typeof LOYALTY_REDEMPTION_STATUSES)[number];
export const LOYALTY_LINK_BY = ['diner', 'cashier'] as const;
export type LoyaltyLinkBy = (typeof LOYALTY_LINK_BY)[number];
export const LOYALTY_ATTEMPT_KINDS = ['phone', 'ip'] as const;
export type LoyaltyAttemptKind = (typeof LOYALTY_ATTEMPT_KINDS)[number];

export const loyaltyMembers = pgTable(
  'loyalty_members',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: uuid('org_id').notNull().references(() => organizations.id, { onDelete: 'restrict' }),
    personId: uuid('person_id').notNull(),
    displayName: text('display_name').notNull(),
    email: text('email'),
    address: text('address'),
    birthday: date('birthday', { mode: 'string' }),
    /** null = never asked (a replayed v1 member): the app asks again at first sign-in. */
    consentedAt: timestamp('consented_at', { withTimezone: true }),
    consentVersion: text('consent_version'),
    status: text('status', { enum: LOYALTY_MEMBER_STATUSES }).notNull().default('active'),
    source: text('source', { enum: LOYALTY_MEMBER_SOURCES }).notNull(),
    lastActivityAt: timestamp('last_activity_at', { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => [
    unique('loyalty_members_org_id_id_unique').on(t.orgId, t.id),
    unique('loyalty_members_person_key').on(t.personId),
    index('loyalty_members_org_activity_idx').on(t.orgId, t.lastActivityAt),
    check('loyalty_members_status_check', sql`${t.status} in ('active','deleted')`),
    check('loyalty_members_source_check', sql`${t.source} in ('app','cashier','v1_replay','v1_legacy_unclaimed')`),
    check('loyalty_members_name_check', sql`${t.status} = 'deleted' or length(btrim(${t.displayName})) between 1 and 120`),
    check('loyalty_members_deleted_shape_check', sql`(${t.status} = 'deleted') = (${t.deletedAt} is not null) and (${t.status} = 'active' or (${t.email} is null and ${t.address} is null and ${t.birthday} is null))`),
    foreignKey({ columns: [t.orgId, t.personId], foreignColumns: [persons.orgId, persons.id], name: 'loyalty_members_person_same_org_fk' }).onDelete('restrict'),
  ],
);

export const loyaltyMemberLogins = pgTable(
  'loyalty_member_logins',
  {
    memberId: uuid('member_id').primaryKey(),
    orgId: uuid('org_id').notNull().references(() => organizations.id, { onDelete: 'restrict' }),
    /** scrypt (packages/auth credentials). Never a bcrypt hash and never the password. */
    passwordHash: text('password_hash'),
    /** A v1 bcrypt hash carried over for ONE accepted sign-in, then re-saved as scrypt and cleared (Open question 3). */
    v1BcryptHash: text('v1_bcrypt_hash'),
    /** A temporary password set by a manager: the member must choose their own at the next sign-in. */
    mustChange: boolean('must_change').notNull().default(false),
    setAt: timestamp('set_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('loyalty_member_logins_one_secret_check', sql`${t.passwordHash} is not null or ${t.v1BcryptHash} is not null`),
    foreignKey({ columns: [t.orgId, t.memberId], foreignColumns: [loyaltyMembers.orgId, loyaltyMembers.id], name: 'loyalty_member_logins_member_same_org_fk' }).onDelete('restrict'),
  ],
);

/** Failed sign-in counters, the pin_attempts pattern: one row per (kind, key hash). The key is an HMAC of the phone or the address, never the phone itself, and exists for phones that are not members too (no enumeration). */
export const loyaltyLoginAttempts = pgTable(
  'loyalty_login_attempts',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: uuid('org_id').notNull().references(() => organizations.id, { onDelete: 'restrict' }),
    kind: text('kind', { enum: LOYALTY_ATTEMPT_KINDS }).notNull(),
    keyHash: text('key_hash').notNull(),
    failCount: integer('fail_count').notNull().default(0),
    windowStartedAt: timestamp('window_started_at', { withTimezone: true }),
    lockedUntil: timestamp('locked_until', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('loyalty_login_attempts_key').on(t.orgId, t.kind, t.keyHash),
    check('loyalty_login_attempts_kind_check', sql`${t.kind} in ('phone','ip')`),
    check('loyalty_login_attempts_count_check', sql`${t.failCount} >= 0`),
  ],
);

export const loyaltyRewards = pgTable(
  'loyalty_rewards',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: uuid('org_id').notNull().references(() => organizations.id, { onDelete: 'restrict' }),
    name: text('name').notNull(),
    description: text('description'),
    pointsCost: integer('points_cost').notNull(),
    kind: text('kind', { enum: LOYALTY_REWARD_KINDS }).notNull(),
    /** fixed = pesos off the bill; percent = 1-100. */
    value: numeric('value', { precision: 12, scale: 2 }).notNull(),
    active: boolean('active').notNull().default(true),
    sortOrder: integer('sort_order').notNull().default(0),
    /** stored_files id; same-org FK hand-added in migration 0333. */
    imageFileId: uuid('image_file_id'),
    maxPerVisit: integer('max_per_visit').notNull().default(1),
    /** null = unlimited. */
    maxClaimsPerStore: integer('max_claims_per_store'),
    createdBy: uuid('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('loyalty_rewards_org_id_id_unique').on(t.orgId, t.id),
    check('loyalty_rewards_name_check', sql`length(btrim(${t.name})) between 1 and 80`),
    check('loyalty_rewards_value_finite_check', sql`${t.value} > '-Infinity'::numeric and ${t.value} < 'Infinity'::numeric`),
    check('loyalty_rewards_cost_check', sql`${t.pointsCost} > 0`),
    check('loyalty_rewards_kind_check', sql`${t.kind} in ('fixed','percent')`),
    check('loyalty_rewards_value_check', sql`(${t.kind} = 'fixed' and ${t.value} > 0) or (${t.kind} = 'percent' and ${t.value} between 1 and 100)`),
    check('loyalty_rewards_per_visit_check', sql`${t.maxPerVisit} >= 1`),
    check('loyalty_rewards_store_cap_check', sql`${t.maxClaimsPerStore} is null or ${t.maxClaimsPerStore} > 0`),
    foreignKey({ columns: [t.orgId, t.createdBy], foreignColumns: [persons.orgId, persons.id], name: 'loyalty_rewards_created_by_same_org_fk' }).onDelete('restrict'),
  ],
);

/** No rows for a reward = offered at every store (v1's allow-list); a row with offered = false is the store's opt-out. */
export const loyaltyRewardStores = pgTable(
  'loyalty_reward_stores',
  {
    rewardId: uuid('reward_id').notNull(),
    storeId: uuid('store_id').notNull(),
    orgId: uuid('org_id').notNull().references(() => organizations.id, { onDelete: 'restrict' }),
    offered: boolean('offered').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('loyalty_reward_stores_pk').on(t.rewardId, t.storeId),
    foreignKey({ columns: [t.orgId, t.rewardId], foreignColumns: [loyaltyRewards.orgId, loyaltyRewards.id], name: 'loyalty_reward_stores_reward_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.storeId], foreignColumns: [stores.orgId, stores.id], name: 'loyalty_reward_stores_store_same_org_fk' }).onDelete('restrict'),
  ],
);

/** The per-store loyalty switch. No row = off (the programme starts off everywhere); the organisation-wide rule loyalty.enabled must also be on. */
export const loyaltyStoreSwitches = pgTable(
  'loyalty_store_switches',
  {
    storeId: uuid('store_id').primaryKey(),
    orgId: uuid('org_id').notNull().references(() => organizations.id, { onDelete: 'restrict' }),
    enabled: boolean('enabled').notNull(),
    updatedBy: uuid('updated_by').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ columns: [t.orgId, t.storeId], foreignColumns: [stores.orgId, stores.id], name: 'loyalty_store_switches_store_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.updatedBy], foreignColumns: [persons.orgId, persons.id], name: 'loyalty_store_switches_updated_by_same_org_fk' }).onDelete('restrict'),
  ],
);

export const loyaltyRedemptions = pgTable(
  'loyalty_redemptions',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: uuid('org_id').notNull().references(() => organizations.id, { onDelete: 'restrict' }),
    memberId: uuid('member_id').notNull(),
    rewardId: uuid('reward_id').notNull(),
    /** The reward as it was when the code was made: later edits do not change a live code. */
    rewardName: text('reward_name').notNull(),
    pointsCost: integer('points_cost').notNull(),
    rewardKind: text('reward_kind', { enum: LOYALTY_REWARD_KINDS }).notNull(),
    rewardValue: numeric('reward_value', { precision: 12, scale: 2 }).notNull(),
    /** Six characters from ABCDEFGHJKMNPQRSTUVWXYZ23456789 (v1's alphabet), crypto-random, unique among HELD codes of the organisation. Never logged or audited. */
    code: text('code').notNull(),
    storeId: uuid('store_id').notNull(),
    /** No foreign key: sessions are purged at cutover. */
    sessionId: uuid('session_id').notNull(),
    status: text('status', { enum: LOYALTY_REDEMPTION_STATUSES }).notNull().default('held'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    /** Set when the cashier applies the code to the bill (status applied). */
    appliedAt: timestamp('applied_at', { withTimezone: true }),
    appliedBy: uuid('applied_by'),
    /** Set when the bill is paid and the points are spent. */
    spentAt: timestamp('spent_at', { withTimezone: true }),
    receiptId: uuid('receipt_id'),
    /** The reward's value in centavos at the moment it was applied to the bill. */
    discountCentavos: integer('discount_centavos'),
    endedAt: timestamp('ended_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('loyalty_redemptions_org_id_id_unique').on(t.orgId, t.id),
    uniqueIndex('loyalty_redemptions_live_code_key').on(t.orgId, t.code).where(sql`${t.status} = 'held'`),
    index('loyalty_redemptions_member_idx').on(t.memberId, t.status),
    index('loyalty_redemptions_session_idx').on(t.sessionId),
    index('loyalty_redemptions_store_reward_idx').on(t.storeId, t.rewardId).where(sql`${t.status} in ('held','applied')`),
    check('loyalty_redemptions_code_check', sql`${t.code} ~ '^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$'`),
    check('loyalty_redemptions_status_check', sql`${t.status} in ('held','applied','released','cancelled')`),
    check('loyalty_redemptions_reward_value_finite_check', sql`${t.rewardValue} > '-Infinity'::numeric and ${t.rewardValue} < 'Infinity'::numeric`),
    check('loyalty_redemptions_cost_check', sql`${t.pointsCost} > 0`),
    check('loyalty_redemptions_applied_shape_check', sql`(${t.status} = 'applied') = (${t.appliedAt} is not null and ${t.appliedBy} is not null and ${t.discountCentavos} is not null) or ${t.status} = 'released'`),
    check('loyalty_redemptions_spent_shape_check', sql`(${t.spentAt} is null) = (${t.receiptId} is null)`),
    foreignKey({ columns: [t.orgId, t.memberId], foreignColumns: [loyaltyMembers.orgId, loyaltyMembers.id], name: 'loyalty_redemptions_member_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.rewardId], foreignColumns: [loyaltyRewards.orgId, loyaltyRewards.id], name: 'loyalty_redemptions_reward_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.storeId], foreignColumns: [stores.orgId, stores.id], name: 'loyalty_redemptions_store_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.appliedBy], foreignColumns: [persons.orgId, persons.id], name: 'loyalty_redemptions_applied_by_same_org_fk' }).onDelete('restrict'),
  ],
);

/** Append-only (trigger, migration 0333). A correction is a new, opposite row. */
export const loyaltyLedger = pgTable(
  'loyalty_ledger',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: uuid('org_id').notNull().references(() => organizations.id, { onDelete: 'restrict' }),
    memberId: uuid('member_id').notNull(),
    kind: text('kind', { enum: LOYALTY_LEDGER_KINDS }).notNull(),
    /** Signed. earn / return_redeem / transfer_in positive; redeem / reverse_earn / transfer_out negative; adjust and v1_sync either, never zero. */
    points: integer('points').notNull(),
    storeId: uuid('store_id'),
    /** No foreign key on session_id and receipt_id: purged at cutover while loyalty is kept. */
    sessionId: uuid('session_id'),
    receiptId: uuid('receipt_id'),
    redemptionId: uuid('redemption_id'),
    /** Plain words: an adjustment's reason, or "short by n points" on a take-back. */
    reason: text('reason'),
    /** Points a take-back could not take (reverse_earn only): counted as "already taken back" so the same refund is never retried. A zero-point reverse_earn row is the marker. */
    shortfall: integer('shortfall').notNull().default(0),
    actorPersonId: uuid('actor_person_id'),
    /** The replay's link row, for rows landed from v1. No foreign key (the replay links are wiped and redone). */
    replayLinkId: uuid('replay_link_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('loyalty_ledger_org_id_id_unique').on(t.orgId, t.id),
    index('loyalty_ledger_member_idx').on(t.memberId, t.createdAt),
    index('loyalty_ledger_receipt_idx').on(t.receiptId, t.kind).where(sql`${t.receiptId} is not null`),
    uniqueIndex('loyalty_ledger_one_earn_per_receipt_key').on(t.receiptId).where(sql`${t.kind} = 'earn'`),
    check('loyalty_ledger_kind_check', sql`${t.kind} in ('earn','redeem','reverse_earn','return_redeem','adjust','transfer_in','transfer_out','v1_opening','v1_sync')`),
    check(
      'loyalty_ledger_sign_check',
      sql`(${t.kind} in ('earn','return_redeem','transfer_in') and ${t.points} > 0) or (${t.kind} in ('redeem','transfer_out') and ${t.points} < 0) or (${t.kind} = 'reverse_earn' and ${t.points} <= 0) or (${t.kind} in ('adjust','v1_sync') and ${t.points} <> 0) or (${t.kind} = 'v1_opening' and ${t.points} >= 0)`,
    ),
    check('loyalty_ledger_shortfall_check', sql`${t.shortfall} >= 0 and (${t.shortfall} = 0 or ${t.kind} = 'reverse_earn') and (${t.kind} <> 'reverse_earn' or ${t.points} < 0 or ${t.shortfall} > 0)`),
    check('loyalty_ledger_adjust_reason_check', sql`${t.kind} <> 'adjust' or (${t.reason} is not null and length(btrim(${t.reason})) >= 3)`),
    foreignKey({ columns: [t.orgId, t.memberId], foreignColumns: [loyaltyMembers.orgId, loyaltyMembers.id], name: 'loyalty_ledger_member_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.storeId], foreignColumns: [stores.orgId, stores.id], name: 'loyalty_ledger_store_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.redemptionId], foreignColumns: [loyaltyRedemptions.orgId, loyaltyRedemptions.id], name: 'loyalty_ledger_redemption_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.actorPersonId], foreignColumns: [persons.orgId, persons.id], name: 'loyalty_ledger_actor_same_org_fk' }).onDelete('restrict'),
  ],
);

/** The card linked to a bill. One member per table session (v1's rule). */
export const loyaltySessionLinks = pgTable(
  'loyalty_session_links',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: uuid('org_id').notNull().references(() => organizations.id, { onDelete: 'restrict' }),
    storeId: uuid('store_id').notNull(),
    /** No foreign key: sessions are purged at cutover. */
    sessionId: uuid('session_id').notNull(),
    memberId: uuid('member_id').notNull(),
    linkedBy: text('link_source', { enum: LOYALTY_LINK_BY }).notNull(),
    linkedByPerson: uuid('linked_by_person'),
    linkedAt: timestamp('linked_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('loyalty_session_links_session_key').on(t.sessionId),
    index('loyalty_session_links_member_idx').on(t.memberId),
    check('loyalty_session_links_by_check', sql`${t.linkedBy} in ('diner','cashier')`),
    check('loyalty_session_links_cashier_person_check', sql`(${t.linkedBy} = 'cashier') = (${t.linkedByPerson} is not null)`),
    foreignKey({ columns: [t.orgId, t.memberId], foreignColumns: [loyaltyMembers.orgId, loyaltyMembers.id], name: 'loyalty_session_links_member_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.storeId], foreignColumns: [stores.orgId, stores.id], name: 'loyalty_session_links_store_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.linkedByPerson], foreignColumns: [persons.orgId, persons.id], name: 'loyalty_session_links_person_same_org_fk' }).onDelete('restrict'),
  ],
);
