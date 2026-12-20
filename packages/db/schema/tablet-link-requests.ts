/**
 * T-766 S1 (migration 0354) - a QR request to link a tablet, the tablet that claimed it, and the manager's decision.
 *
 * A manager opens Add tablet on a store: a row is made and the page shows a QR holding a one-time secret (only its KEYED HASH, `code_digest`, is stored). A tablet scans it
 * and CLAIMS the row (first claim wins): the server mints the tablet's own cookie secret (only its keyed hash, `device_digest`, is stored) and a 4-digit `match_code`. The
 * manager reads the digits off the tablet, types them, and approves: that inserts the `pos_tablet_pairings` row, whose `cookie_digest` is this row's `device_digest`.
 * Nothing here is ever deleted by the app. Born in v2: class purge. Same-org twins from birth (T-398).
 *
 * NOTE: hand-added in migration 0354 - the partial unique index `tablet_link_requests_device_digest_unique` (device_digest) WHERE device_digest IS NOT NULL, the partial index
 * `tablet_link_requests_open_idx`, the shape CHECKs (decided, claimed, match code, device note, wrong codes, contested, pairing), ENABLE + FORCE RLS with the policy
 * `tablet_link_requests_org_isolation`, and the grants (SELECT, INSERT, UPDATE on wrong_codes, contested_at, decided_at, decided_by, decision, pairing_id; no DELETE).
 */
import { sql } from 'drizzle-orm';
import { foreignKey, index, integer, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { organizations } from './organizations';
import { persons } from './persons';
import { posTabletPairings } from './pos-tablet-pairings';
import { stores } from './stores';

export const TABLET_LINK_DECISIONS = ['approved', 'declined', 'cancelled'] as const;
export type TabletLinkDecision = (typeof TABLET_LINK_DECISIONS)[number];

export const tabletLinkRequests = pgTable(
  'tablet_link_requests',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: uuid('org_id').notNull().references(() => organizations.id, { onDelete: 'restrict' }),
    storeId: uuid('store_id').notNull(),
    /** Keyed hash (hex) of the QR's 32 random bytes. The bytes themselves are never stored. */
    codeDigest: text('code_digest').notNull(),
    createdBy: uuid('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    /** The QR works until here (5 minutes after it was made). */
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    claimedAt: timestamp('claimed_at', { withTimezone: true }),
    /** Keyed hash (hex) of the tablet's new cookie secret; becomes `pos_tablet_pairings.cookie_digest` on approval. */
    deviceDigest: text('device_digest'),
    /** 4 digits, shown on the TABLET only; the manager types them. Not a secret on its own (a wrong guess is counted, 3 cancel the request). */
    matchCode: text('match_code'),
    /** Tablet-supplied text (a trimmed browser family, 80 characters). Rendered as text only. */
    deviceNote: text('device_note'),
    /** A second device presented the same code after the first claimed it: Approve is off for this request. */
    contestedAt: timestamp('contested_at', { withTimezone: true }),
    wrongCodes: integer('wrong_codes').notNull().default(0),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    decidedBy: uuid('decided_by'),
    decision: text('decision', { enum: TABLET_LINK_DECISIONS }),
    pairingId: uuid('pairing_id'),
  },
  (t) => [
    uniqueIndex('tablet_link_requests_code_digest_unique').on(t.codeDigest),
    // NOTE: tablet_link_requests_device_digest_unique (device_digest) WHERE device_digest IS NOT NULL - hand-added in migration 0354.
    uniqueIndex('tablet_link_requests_device_digest_unique').on(t.deviceDigest).where(sql`${t.deviceDigest} is not null`),
    index('tablet_link_requests_open_idx').on(t.orgId, t.storeId, t.createdBy).where(sql`${t.decidedAt} is null`),
    foreignKey({ columns: [t.orgId, t.storeId], foreignColumns: [stores.orgId, stores.id], name: 'tablet_link_requests_store_id_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.createdBy], foreignColumns: [persons.orgId, persons.id], name: 'tablet_link_requests_created_by_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.decidedBy], foreignColumns: [persons.orgId, persons.id], name: 'tablet_link_requests_decided_by_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.pairingId], foreignColumns: [posTabletPairings.orgId, posTabletPairings.id], name: 'tablet_link_requests_pairing_id_same_org_fk' }).onDelete('restrict'),
  ],
);

export type TabletLinkRequest = typeof tabletLinkRequests.$inferSelect;
