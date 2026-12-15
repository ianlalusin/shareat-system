/**
 * T-725 R0 (migration 0322) - the v1 -> v2 replay harness: its runs and its link table.
 * docs/tasks/725-replay-harness.md. Ian, 14 Dec 2026: in January every store keeps using v1; every v1 record is replayed into the LIVE v2.
 *
 * `v1_replay_runs`  - one row per replay or wipe command: who, which kinds, stores and dates, how it went, and counts (jsonb).
 * `v1_replay_links` - one row per v1 record the replay judged: (kind, v1 document path) -> `landed` (a v2 document was made; `v2_table` + `v2_id` say which)
 *                     or `refused` (a plain reason; no v2 document). There is no third state: a record is only ever in one of the two, and the row is written in
 *                     the SAME transaction as the v2 document it describes. `v1_hash` is the content hash of the v1 document when it was judged, so a re-run
 *                     can tell "nothing changed" from "changed in v1"; a landed row whose v1 document changed since carries the reason `changed in v1`.
 *                     `v1_amount` is the record's money in v1 (pesos, two decimals) for the match report.
 *
 * `v1_replay_settings` - one row per org: `actor_person_id`, the replay actor, identified by this stored id and never by display name (audit blocker: a person
 *                     renamed to the actor's name must never become it). Written once, never updated.
 *
 * `v2_id` is polymorphic by `v2_table`, so it carries no FK (the v1_master_links pattern); a wipe resolves it and refuses any row the link does not own.
 *
 * NOTE: hand-added in migration 0322 - ENABLE + FORCE RLS and the org-isolation policies, the grants (runs: SELECT, INSERT, UPDATE; links: SELECT, INSERT,
 * UPDATE, DELETE), the status / state / mode CHECKs, the unique index `v1_replay_links_org_kind_path_key`, the composite same-org FKs
 * `v1_replay_runs_started_by_same_org_fk`, `v1_replay_links_run_id_same_org_fk` and `v1_replay_links_store_id_same_org_fk`, `v1_replay_settings_actor_person_id_same_org_fk` (plus the settings RLS policy and its SELECT, INSERT grant), and the `(org_id, id)` unique on
 * the runs table they point at.
 */
import { sql } from 'drizzle-orm';
import { boolean, check, date, foreignKey, index, jsonb, numeric, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { organizations } from './organizations';
import { persons } from './persons';
import { stores } from './stores';

export const V1_REPLAY_MODES = ['replay', 'wipe'] as const;
export const V1_REPLAY_RUN_STATUSES = ['running', 'succeeded', 'failed'] as const;
export const V1_REPLAY_LINK_STATES = ['landed', 'refused'] as const;
export type V1ReplayMode = (typeof V1_REPLAY_MODES)[number];
export type V1ReplayRunStatus = (typeof V1_REPLAY_RUN_STATUSES)[number];
export type V1ReplayLinkState = (typeof V1_REPLAY_LINK_STATES)[number];

/** What a run counted, as stored in `v1_replay_runs.counts`. */
export interface V1ReplayCounts {
  readonly seen: number;
  readonly landed: number;
  readonly refused: number;
  readonly alreadyLanded: number;
  readonly changedInV1: number;
  readonly wiped: number;
  /** Records a non-refusal error stopped (no link written, so the next run retries them). */
  readonly errors: number;
  /** First few error sentences, for the run page. */
  readonly errorNotes: readonly string[];
}

export const v1ReplayRuns = pgTable(
  'v1_replay_runs',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    startedBy: uuid('started_by')
      .notNull()
      .references(() => persons.id, { onDelete: 'restrict' }),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    kinds: text('kinds').array().notNull(),
    /** The stores the run was asked about; empty = every store that has a v1 ERP store id. */
    storeIds: uuid('store_ids').array().notNull().default(sql`'{}'::uuid[]`),
    dateFrom: date('date_from', { mode: 'string' }).notNull(),
    dateTo: date('date_to', { mode: 'string' }).notNull(),
    mode: text('mode', { enum: V1_REPLAY_MODES }).notNull(),
    status: text('status', { enum: V1_REPLAY_RUN_STATUSES }).notNull().default('running'),
    counts: jsonb('counts').$type<V1ReplayCounts>(),
  },
  (t) => [
    check('v1_replay_runs_mode_check', sql`${t.mode} in ('replay', 'wipe')`),
    check('v1_replay_runs_status_check', sql`${t.status} in ('running', 'succeeded', 'failed')`),
    check('v1_replay_runs_dates_check', sql`${t.dateFrom} <= ${t.dateTo}`),
    index('v1_replay_runs_org_started_idx').on(t.orgId, t.startedAt),
    // Same-org twin of the persons FK above (T-398): RLS checks only this row's own org_id and the FK check runs as the table owner.
    foreignKey({
      columns: [t.orgId, t.startedBy],
      foreignColumns: [persons.orgId, persons.id],
      name: 'v1_replay_runs_started_by_same_org_fk',
    }).onDelete('restrict'),
    // NOTE: v1_replay_runs_org_id_id_unique UNIQUE (org_id, id) - hand-added in migration 0322, no Drizzle mirror here. Trivially true; it is the target of
    // v1_replay_links_run_id_same_org_fk.
  ],
);

export const v1ReplayLinks = pgTable(
  'v1_replay_links',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    runId: uuid('run_id')
      .notNull()
      .references(() => v1ReplayRuns.id, { onDelete: 'restrict' }),
    kind: text('kind').notNull(),
    storeId: uuid('store_id').references(() => stores.id, { onDelete: 'restrict' }),
    businessDate: date('business_date', { mode: 'string' }),
    v1Path: text('v1_path').notNull(),
    v1Hash: text('v1_hash').notNull(),
    state: text('state', { enum: V1_REPLAY_LINK_STATES }).notNull(),
    v2Table: text('v2_table'),
    /** Polymorphic by `v2_table`: no FK. */
    v2Id: uuid('v2_id'),
    reason: text('reason'),
    /** The record's money in v1, pesos with two decimals; null when the kind has none. */
    v1Amount: numeric('v1_amount', { precision: 14, scale: 2 }),
    /** T-726 (0329): {field: value} v1 held for a field another v2 record owns; the match compares it once that kind has landed. */
    v1Checks: jsonb('v1_checks').$type<Record<string, unknown>>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('v1_replay_links_org_kind_path_key').on(t.orgId, t.kind, t.v1Path),
    index('v1_replay_links_org_kind_date_idx').on(t.orgId, t.kind, t.businessDate),
    index('v1_replay_links_v2_idx').on(t.orgId, t.v2Table, t.v2Id),
    check('v1_replay_links_state_check', sql`${t.state} in ('landed', 'refused')`),
    // The state machine in the data: landed names its v2 document and has no refusal sentence (except `changed in v1`); refused names no document and has one.
    check(
      'v1_replay_links_state_shape_check',
      sql`(${t.state} = 'landed' and ${t.v2Table} is not null and ${t.v2Id} is not null) or (${t.state} = 'refused' and ${t.v2Table} is null and ${t.v2Id} is null and ${t.reason} is not null)`,
    ),
    check('v1_replay_links_v1_path_not_blank_check', sql`btrim(${t.v1Path}) <> ''`),
    check('v1_replay_links_v1_amount_finite_check', sql`${t.v1Amount} > '-Infinity'::numeric and ${t.v1Amount} < 'Infinity'::numeric`),
    foreignKey({
      columns: [t.orgId, t.runId],
      foreignColumns: [v1ReplayRuns.orgId, v1ReplayRuns.id],
      name: 'v1_replay_links_run_id_same_org_fk',
    }).onDelete('restrict'),
    foreignKey({
      columns: [t.orgId, t.storeId],
      foreignColumns: [stores.orgId, stores.id],
      name: 'v1_replay_links_store_id_same_org_fk',
    }).onDelete('restrict'),
  ],
);

export const v1ReplaySettings = pgTable(
  'v1_replay_settings',
  {
    orgId: uuid('org_id')
      .primaryKey()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    actorPersonId: uuid('actor_person_id')
      .notNull()
      .references(() => persons.id, { onDelete: 'restrict' }),
    /** T-732 S2 (0332): Ian's switch. When ON, the replay actor alone may verify a replayed bill v1 shows verified. OFF by default; shareat_app may UPDATE only this column. */
    verifyOldBills: boolean('verify_old_bills').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      columns: [t.orgId, t.actorPersonId],
      foreignColumns: [persons.orgId, persons.id],
      name: 'v1_replay_settings_actor_person_id_same_org_fk',
    }).onDelete('restrict'),
  ],
);

export type V1ReplayRunRow = typeof v1ReplayRuns.$inferSelect;
export type V1ReplayLinkRow = typeof v1ReplayLinks.$inferSelect;
