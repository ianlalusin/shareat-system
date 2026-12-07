/**
 * T-688 (migration 0313, C:\shareat\688-spec.md) - "untick one permission for one person". Ian, 5 Dec 2026: give a permission to every cashier, later decide
 * one cashier must not have it, and untick it for that person alone, every other cashier unaffected.
 *
 * One ACTIVE row says: this person may NOT use this capability - at this store for a store-scoped capability (`store_id` set), everywhere for an org-scoped one (`store_id` NULL) -
 * whatever their role or any grant or position says. authorize() reads it after the organisation check and before the role/grant OR, so a block always wins.
 * It is a row about a PERSON, exactly like a person_grants row: a position never enters the check path, and reconcilePositionGrants neither reads nor writes this table
 * (a job change cannot undo a block). Lifting a block sets `lifted_*`; the row stays, so "who could not do this in March" stays answerable. Append-and-lift, never deleted.
 *
 * NOTE: hand-added in migration 0313 - ENABLE + FORCE ROW LEVEL SECURITY and the org-isolation policy; the same-org composite FKs; the reason / lift CHECKs; the partial UNIQUE INDEX on
 * (person, capability, COALESCE(store, nil uuid)) WHERE lifted_at IS NULL (an expression index drizzle cannot say: one active block per person, capability and store); the column-level
 * UPDATE grant (lifted_*). No DELETE is granted.
 */
import { sql } from 'drizzle-orm';
import { check, foreignKey, index, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { organizations } from './organizations';
import { persons } from './persons';
import { stores } from './stores';

export const personCapabilityBlocks = pgTable(
  'person_capability_blocks',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    personId: uuid('person_id')
      .notNull()
      .references(() => persons.id, { onDelete: 'restrict' }),
    /** A `Capability` value (packages/auth). Deliberately not a DB check constraint - same as person_grants.grant_name. */
    capability: text('capability').notNull(),
    /** The store the block applies at, for a store-scoped capability; NULL for an org-scoped one (the domain function enforces which). */
    storeId: uuid('store_id').references(() => stores.id, { onDelete: 'restrict' }),
    /** Why, in the blocker's words; at least 8 characters once trimmed. */
    reason: text('reason').notNull(),
    blockedBy: uuid('blocked_by')
      .notNull()
      .references(() => persons.id, { onDelete: 'restrict' }),
    blockedAt: timestamp('blocked_at', { withTimezone: true }).notNull().defaultNow(),
    liftedBy: uuid('lifted_by').references(() => persons.id, { onDelete: 'restrict' }),
    liftedAt: timestamp('lifted_at', { withTimezone: true }),
    liftReason: text('lift_reason'),
  },
  (t) => [
    unique('person_capability_blocks_org_id_unique').on(t.orgId, t.id),
    index('person_capability_blocks_person_idx').on(t.personId),
    index('person_capability_blocks_store_idx').on(t.storeId),
    // NOTE: person_capability_blocks_active_unique UNIQUE (person_id, capability, COALESCE(store_id, nil uuid)) WHERE lifted_at IS NULL, hand-added in migration 0313.
    check('person_capability_blocks_reason_check', sql`char_length(btrim(${t.reason})) >= 8`),
    // All three lift columns together or none; a lift reason is never blank (null-blind trap avoided: explicit IS NOT NULL terms).
    check(
      'person_capability_blocks_lift_check',
      sql`(${t.liftedAt} is null and ${t.liftedBy} is null and ${t.liftReason} is null)
          or (${t.liftedAt} is not null and ${t.liftedBy} is not null and ${t.liftReason} is not null and btrim(${t.liftReason}) <> '')`,
    ),
    foreignKey({ columns: [t.orgId, t.personId], foreignColumns: [persons.orgId, persons.id], name: 'person_capability_blocks_person_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.storeId], foreignColumns: [stores.orgId, stores.id], name: 'person_capability_blocks_store_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.blockedBy], foreignColumns: [persons.orgId, persons.id], name: 'person_capability_blocks_blocked_by_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.liftedBy], foreignColumns: [persons.orgId, persons.id], name: 'person_capability_blocks_lifted_by_same_org_fk' }).onDelete('restrict'),
  ],
);

export type PersonCapabilityBlockRow = typeof personCapabilityBlocks.$inferSelect;
