/**
 * T-464 (migration 0212) - which browser is the store's paired POS tablet.
 * docs/tasks/464-pos-tablet-sign-in.md.
 *
 * A manager or admin pairs a tablet once. The server mints 32 random bytes, keeps only their sha256 here (`cookie_digest`), and the
 * tablet keeps the bytes in one httpOnly cookie. After that the sign-in screen asks only Employee ID + PIN. Revoking sets
 * `revoked_at`; nothing is ever deleted. SEVERAL live pairings per store since T-676 (migration 0310; names unique per store). Replacing a tablet revokes the old one in the same transaction.
 *
 * The pre-sign-in lookup (token hash -> live pairing) is the one lookup of bible row 382 on the auth door; it reads this table only.
 * Same-org composite FKs from birth (T-398), so this table is NOT in same-org-fk-exemptions.
 *
 * T-766 S1 (migration 0354): `tablet_no` (1, 2, 3 per store, never reused; the repo takes the next one under the store lock, a BEFORE INSERT trigger fills it when an insert omits it) and `pos_enabled`
 * (the POS switch: off = cashier sign-in on this tablet is refused). This row IS 'the tablet'; `clock_terminals.pairing_id` points at it (S2 writes it).
 */
import { sql } from 'drizzle-orm';
import { boolean, check, foreignKey, index, integer, pgTable, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { organizations } from './organizations';
import { persons } from './persons';
import { stores } from './stores';

export const posTabletPairings = pgTable(
  'pos_tablet_pairings',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    storeId: uuid('store_id').notNull(),
    /** What the manager called it ("Lipa counter"); shown on the sign-in screen and typed back to un-pair. */
    label: text('label').notNull(),
    /** keyed sha256 (hex) of the cookie's 32 random bytes. The bytes themselves are never stored. */
    cookieDigest: text('cookie_digest').notNull(),
    pairedBy: uuid('paired_by').notNull(),
    pairedAt: timestamp('paired_at', { withTimezone: true }).notNull().defaultNow(),
    /** Set on each successful tablet sign-in; a pairing unused for 30 days stops resolving. */
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    /** revoked_at and revoked_by are NULL together while the pairing is live. */
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    revokedBy: uuid('revoked_by'),
    revokeReason: text('revoke_reason'),
    /** T-766 S1: the POS switch. Off = cashier sign-in on this tablet is refused and its open cashier sessions end. */
    posEnabled: boolean('pos_enabled').notNull().default(true),
    /** T-785 S3: the Stockroom switch (migration 0365). On = Employee ID + PIN opens `/stockroom` on this device. */
    stockroomEnabled: boolean('stockroom_enabled').notNull().default(false),
    /** T-766 S1: the tablet's number in its store (1, 2, 3 in link order). Never reused: a removed tablet keeps its row and its number. */
    tabletNo: integer('tablet_no').notNull(),
  },
  (t) => [
    uniqueIndex('pos_tablet_pairings_cookie_digest_unique').on(t.cookieDigest),
    // NOTE: partial unique expression index, hand-added in migration 0310 (T-676; it replaced 0212's one-live-pairing-per-store index) - a live tablet's NAME is unique within its store.
    uniqueIndex('pos_tablet_pairings_live_store_label_unique').on(t.storeId, sql`lower(${t.label})`).where(sql`${t.revokedAt} is null`),
    index('pos_tablet_pairings_org_store_idx').on(t.orgId, t.storeId),
    // NOTE: pos_tablet_pairings_set_tablet_no_trg (BEFORE INSERT, fills tablet_no when omitted) and the check tablet_no > 0 - hand-added in migration 0354.
    unique('pos_tablet_pairings_store_tablet_no_unique').on(t.storeId, t.tabletNo),
    unique('pos_tablet_pairings_org_id_id_unique').on(t.orgId, t.id),
    check('pos_tablet_pairings_label_check', sql`length(btrim(${t.label})) > 0`),
    check('pos_tablet_pairings_revoked_shape_check', sql`(${t.revokedAt} is null) = (${t.revokedBy} is null)`),
    foreignKey({ columns: [t.orgId, t.storeId], foreignColumns: [stores.orgId, stores.id], name: 'pos_tablet_pairings_store_id_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.pairedBy], foreignColumns: [persons.orgId, persons.id], name: 'pos_tablet_pairings_paired_by_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.revokedBy], foreignColumns: [persons.orgId, persons.id], name: 'pos_tablet_pairings_revoked_by_same_org_fk' }).onDelete('restrict'),
  ],
);

export type PosTabletPairing = typeof posTabletPairings.$inferSelect;
