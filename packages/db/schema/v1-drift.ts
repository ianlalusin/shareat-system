/**
 * T-735 S1 (migration 0338) - the nightly "what changed in v1" findings. docs/tasks/735-v1-nightly-drift-check.md.
 *
 * One row per OPEN finding about a v1 record the replay copied (or should have): `added` (v1 has a record the replay never judged), `edited` (its content hash differs from the
 * link's `v1_hash`), `deleted` (a link whose v1 document is no longer listed). The check reads v1 and `v1_replay_links` and writes only this table (plus the existing `changed in v1`
 * flag on an edited landed link): it lands, voids and posts nothing. A finding clears itself when a later check finds v1 and the link agree (`cleared_at`, no `cleared_by`);
 * a person may dismiss a `deleted` finding with a reason (`cleared_by` + `clear_reason`, audited).
 *
 * T-735 S2 (migration 0346): store_id and business_date are NULL together for an ORG-WIDE finding (a loyalty member); the pair CHECK keeps them in step.
 *
 * NOTE: hand-added in migration 0338 - ENABLE + FORCE RLS and the policy `v1_drift_org_isolation`, the grants (SELECT, INSERT, UPDATE on the status columns; no DELETE), the CHECKs
 * (`v1_drift_change_check`, `v1_drift_v1_path_not_blank_check`, `v1_drift_cleared_shape_check`, `v1_drift_dismiss_deleted_only_check`), the partial unique index
 * `v1_drift_open_org_kind_path_key` (org_id, kind, v1_path) WHERE cleared_at IS NULL, and the composite same-org FKs `v1_drift_store_id_same_org_fk` and `v1_drift_cleared_by_same_org_fk`.
 */
import { sql } from 'drizzle-orm';
import { check, date, foreignKey, index, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { organizations } from './organizations';
import { persons } from './persons';
import { stores } from './stores';

export const V1_DRIFT_CHANGES = ['added', 'edited', 'deleted'] as const;
export type V1DriftChange = (typeof V1_DRIFT_CHANGES)[number];

export const v1Drift = pgTable(
  'v1_drift',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    storeId: uuid('store_id')
      .references(() => stores.id, { onDelete: 'restrict' }),
    kind: text('kind').notNull(),
    v1Path: text('v1_path').notNull(),
    businessDate: date('business_date', { mode: 'string' }),
    change: text('change', { enum: V1_DRIFT_CHANGES }).notNull(),
    firstSeenAt: timestamp('first_seen_at', { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
    clearedAt: timestamp('cleared_at', { withTimezone: true }),
    clearedBy: uuid('cleared_by').references(() => persons.id, { onDelete: 'restrict' }),
    clearReason: text('clear_reason'),
  },
  (t) => [
    check('v1_drift_change_check', sql`${t.change} in ('added', 'edited', 'deleted')`),
    check('v1_drift_v1_path_not_blank_check', sql`btrim(${t.v1Path}) <> ''`),
    check(
      'v1_drift_cleared_shape_check',
      sql`(${t.clearedAt} is null and ${t.clearedBy} is null and ${t.clearReason} is null) or (${t.clearedAt} is not null and ${t.clearReason} is not null and btrim(${t.clearReason}) <> '')`,
    ),
    check('v1_drift_dismiss_deleted_only_check', sql`${t.clearedBy} is null or ${t.change} = 'deleted'`),
    check('v1_drift_org_wide_pair_check', sql`(${t.storeId} is null) = (${t.businessDate} is null)`),
    index('v1_drift_org_store_date_idx').on(t.orgId, t.storeId, t.businessDate),
    // NOTE: v1_drift_open_org_kind_path_key UNIQUE (org_id, kind, v1_path) WHERE cleared_at IS NULL AND store_id IS NOT NULL (0338, narrowed in 0346) and v1_drift_open_org_wide_key (same columns, WHERE cleared_at IS NULL AND store_id IS NULL; 0346) - hand-added (a partial index has no Drizzle mirror here).
    foreignKey({ columns: [t.orgId, t.storeId], foreignColumns: [stores.orgId, stores.id], name: 'v1_drift_store_id_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.clearedBy], foreignColumns: [persons.orgId, persons.id], name: 'v1_drift_cleared_by_same_org_fk' }).onDelete('restrict'),
  ],
);

export type V1DriftRow = typeof v1Drift.$inferSelect;
