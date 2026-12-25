/**
 * The only place SQL is written for `pos_tablet_pairings` (T-464, migration 0212).
 * docs/tasks/464-pos-tablet-sign-in.md.
 *
 * Every org-principal read is org-scoped explicitly as well as by RLS. Nothing here deletes: a replaced or un-paired tablet is REVOKED.
 * `findLiveByTokenHash` is the exception on purpose: it runs on the auth door BEFORE the org is known (bible row 382), so it takes no org,
 * and it is the only function here that does.
 */
import { and, asc, desc, eq, isNull, sql } from 'drizzle-orm';
import type { Tx } from '../client';
import { posTabletPairings } from '../../schema/pos-tablet-pairings';
import { persons } from '../../schema/persons';

/** A pairing unused for this long stops resolving (the tablet left in a drawer goes dead on its own). */
export const PAIRING_IDLE_DAYS = 30;

export interface LivePairing {
  readonly id: string;
  readonly orgId: string;
  readonly storeId: string;
  readonly label: string;
  /** T-766 S1: the POS switch. Off = every POS caller refuses this tablet (cashier sign-in, the /api/pos routes, the /pos pages). */
  readonly posEnabled: boolean;
}

/**
 * ⭐ The auth-door lookup (bible row 382): token hash -> the live pairing, or nothing.
 * "Live" = not revoked AND used (or paired) within the last 30 days, on the DATABASE's clock. It reads this one table and selects
 * six columns (T-766 S1 added the POS switch); an unknown hash, a revoked row and a stale row all return undefined.
 */
export async function findLiveByTokenHash(tx: Tx, tokenHash: string): Promise<(LivePairing & { pairedAt: Date }) | undefined> {
  const [row] = await tx
    .select({ id: posTabletPairings.id, orgId: posTabletPairings.orgId, storeId: posTabletPairings.storeId, label: posTabletPairings.label, posEnabled: posTabletPairings.posEnabled, pairedAt: posTabletPairings.pairedAt })
    .from(posTabletPairings)
    .where(
      and(
        eq(posTabletPairings.cookieDigest, tokenHash),
        isNull(posTabletPairings.revokedAt),
        sql`coalesce(${posTabletPairings.lastUsedAt}, ${posTabletPairings.pairedAt}) > now() - make_interval(days => ${PAIRING_IDLE_DAYS})`,
      ),
    )
    .limit(1);
  return row;
}

/** T-785 S3: `findLiveByTokenHash` for a stockroom phone: the same auth-door read, and only a tablet whose Stockroom switch is on. */
export async function findLiveStockroomByTokenHash(tx: Tx, tokenHash: string): Promise<Omit<LivePairing, 'posEnabled'> | undefined> {
  const [row] = await tx
    .select({ id: posTabletPairings.id, orgId: posTabletPairings.orgId, storeId: posTabletPairings.storeId, label: posTabletPairings.label })
    .from(posTabletPairings)
    .where(
      and(
        eq(posTabletPairings.cookieDigest, tokenHash),
        isNull(posTabletPairings.revokedAt),
        eq(posTabletPairings.stockroomEnabled, true),
        sql`coalesce(${posTabletPairings.lastUsedAt}, ${posTabletPairings.pairedAt}) > now() - make_interval(days => ${PAIRING_IDLE_DAYS})`,
      ),
    )
    .limit(1);
  return row;
}

export interface PairingByDigest {
  readonly id: string;
  readonly orgId: string;
  readonly storeId: string;
  readonly label: string;
  /** Not revoked AND used (or paired) within the idle window - the same test as `findLiveByTokenHash`, on the DATABASE's clock. */
  readonly live: boolean;
  readonly revokeReason: string | null;
  readonly pairedAt: Date;
  readonly posEnabled: boolean;
}

/**
 * T-667 S2: the SAME auth-door lookup as `findLiveByTokenHash` (bible row 382: one table, token hash in) but WITHOUT the live filter, so the
 * sign-in screen can say WHY a tablet stopped working instead of silently forgetting it. It selects eight columns of this one table; no join.
 */
export async function findByTokenHash(tx: Tx, tokenHash: string): Promise<PairingByDigest | undefined> {
  const [row] = await tx
    .select({
      id: posTabletPairings.id,
      orgId: posTabletPairings.orgId,
      storeId: posTabletPairings.storeId,
      label: posTabletPairings.label,
      pairedAt: posTabletPairings.pairedAt,
      revokeReason: posTabletPairings.revokeReason,
      posEnabled: posTabletPairings.posEnabled,
      live: sql<boolean>`(${posTabletPairings.revokedAt} is null and coalesce(${posTabletPairings.lastUsedAt}, ${posTabletPairings.pairedAt}) > now() - make_interval(days => ${PAIRING_IDLE_DAYS}))`,
    })
    .from(posTabletPairings)
    .where(eq(posTabletPairings.cookieDigest, tokenHash))
    .limit(1);
  return row;
}

export interface PairingRow extends LivePairing {
  readonly tabletNo: number;
  readonly stockroomEnabled: boolean;
  readonly pairedBy: string;
  readonly pairedByName: string;
  readonly pairedAt: Date;
  readonly lastUsedAt: Date | null;
  readonly revokedAt: Date | null;
  readonly revokeReason: string | null;
}

const listCols = {
  id: posTabletPairings.id,
  orgId: posTabletPairings.orgId,
  storeId: posTabletPairings.storeId,
  label: posTabletPairings.label,
  posEnabled: posTabletPairings.posEnabled,
  tabletNo: posTabletPairings.tabletNo,
  stockroomEnabled: posTabletPairings.stockroomEnabled,
  pairedBy: posTabletPairings.pairedBy,
  pairedByName: persons.displayName,
  pairedAt: posTabletPairings.pairedAt,
  lastUsedAt: posTabletPairings.lastUsedAt,
  revokedAt: posTabletPairings.revokedAt,
  revokeReason: posTabletPairings.revokeReason,
};

/** T-676: the live tablets of a store, `FOR UPDATE` (oldest first): several per store since migration 0310. */
export async function listLiveForStoreForUpdate(tx: Tx, orgId: string, storeId: string): Promise<{ id: string; label: string }[]> {
  return tx
    .select({ id: posTabletPairings.id, label: posTabletPairings.label })
    .from(posTabletPairings)
    .where(and(eq(posTabletPairings.orgId, orgId), eq(posTabletPairings.storeId, storeId), isNull(posTabletPairings.revokedAt)))
    .orderBy(asc(posTabletPairings.pairedAt))
    .for('update');
}

/** T-676: does a live tablet of this store already carry this name (case-folded, the same fold as the unique index)? */
export async function liveLabelTaken(tx: Tx, orgId: string, storeId: string, label: string, exceptId?: string): Promise<boolean> {
  const [row] = await tx
    .select({ id: posTabletPairings.id })
    .from(posTabletPairings)
    .where(and(eq(posTabletPairings.orgId, orgId), eq(posTabletPairings.storeId, storeId), isNull(posTabletPairings.revokedAt), sql`lower(${posTabletPairings.label}) = lower(${label})`, ...(exceptId ? [sql`${posTabletPairings.id} <> ${exceptId}::uuid`] : [])))
    .limit(1);
  return !!row;
}

/** One pairing by id (live or not), for the page's action to check the retyped label against the RECORD'S label. Read-only. */
export async function getById(tx: Tx, orgId: string, id: string): Promise<(LivePairing & { revokedAt: Date | null }) | undefined> {
  const [row] = await tx
    .select({
      id: posTabletPairings.id,
      orgId: posTabletPairings.orgId,
      storeId: posTabletPairings.storeId,
      label: posTabletPairings.label,
      posEnabled: posTabletPairings.posEnabled,
      revokedAt: posTabletPairings.revokedAt,
    })
    .from(posTabletPairings)
    .where(and(eq(posTabletPairings.orgId, orgId), eq(posTabletPairings.id, id)))
    .limit(1);
  return row;
}

export async function getByIdForUpdate(tx: Tx, orgId: string, id: string): Promise<(LivePairing & { revokedAt: Date | null; stockroomEnabled: boolean }) | undefined> {
  const [row] = await tx
    .select({
      id: posTabletPairings.id,
      orgId: posTabletPairings.orgId,
      storeId: posTabletPairings.storeId,
      label: posTabletPairings.label,
      posEnabled: posTabletPairings.posEnabled,
      stockroomEnabled: posTabletPairings.stockroomEnabled,
      revokedAt: posTabletPairings.revokedAt,
    })
    .from(posTabletPairings)
    .where(and(eq(posTabletPairings.orgId, orgId), eq(posTabletPairings.id, id)))
    .limit(1)
    .for('update');
  return row;
}

/**
 * The new tablet's row. `tablet_no` is the store's next number (never reused: revoked rows count), read in the same statement; the CALLER holds the store row lock (`lockStoreForUpdate`), so two inserts
 * for one store queue and cannot read the same maximum. The unique (store_id, tablet_no) constraint is the backstop. `posEnabled` defaults on.
 */
export async function insertPairing(
  tx: Tx,
  input: { orgId: string; storeId: string; label: string; tokenHash: string; pairedBy: string; posEnabled?: boolean; stockroomEnabled?: boolean },
): Promise<{ id: string; tabletNo: number }> {
  const [row] = await tx
    .insert(posTabletPairings)
    .values({
      orgId: input.orgId,
      storeId: input.storeId,
      label: input.label,
      cookieDigest: input.tokenHash,
      pairedBy: input.pairedBy,
      posEnabled: input.posEnabled ?? true,
      stockroomEnabled: input.stockroomEnabled ?? false,
      tabletNo: sql`(select coalesce(max(p.tablet_no), 0) + 1 from pos_tablet_pairings p where p.store_id = ${input.storeId}::uuid)`,
    })
    .returning({ id: posTabletPairings.id, tabletNo: posTabletPairings.tabletNo });
  return { id: row!.id, tabletNo: row!.tabletNo }; // ! is safe: a successful insert .returning() always yields its row
}

/** T-766 S1: the POS switch of a LIVE tablet. True when a row was changed (false = no live tablet by that id in the org). */
export async function setPosEnabled(tx: Tx, orgId: string, id: string, enabled: boolean): Promise<boolean> {
  const rows = await tx
    .update(posTabletPairings)
    .set({ posEnabled: enabled })
    .where(and(eq(posTabletPairings.orgId, orgId), eq(posTabletPairings.id, id), isNull(posTabletPairings.revokedAt)))
    .returning({ id: posTabletPairings.id });
  return rows.length === 1;
}

/** T-785 S3: the Stockroom switch of a LIVE tablet. True when a row was changed. */
export async function setStockroomEnabled(tx: Tx, orgId: string, id: string, enabled: boolean): Promise<boolean> {
  const rows = await tx
    .update(posTabletPairings)
    .set({ stockroomEnabled: enabled })
    .where(and(eq(posTabletPairings.orgId, orgId), eq(posTabletPairings.id, id), isNull(posTabletPairings.revokedAt)))
    .returning({ id: posTabletPairings.id });
  return rows.length === 1;
}

/** T-785 S3: `touchLastUsed` for a stockroom sign-in: the row lock, and false when the switch went off or the tablet was removed meanwhile. */
export async function touchLastUsedForStockroom(tx: Tx, orgId: string, id: string): Promise<boolean> {
  const rows = await tx
    .update(posTabletPairings)
    .set({ lastUsedAt: sql`now()` })
    .where(and(eq(posTabletPairings.orgId, orgId), eq(posTabletPairings.id, id), isNull(posTabletPairings.revokedAt), eq(posTabletPairings.stockroomEnabled, true)))
    .returning({ id: posTabletPairings.id });
  return rows.length === 1;
}

/** T-667 S5: rename a LIVE tablet (the label only; the cookie, store and history do not change). True when a row was changed. */
export async function rename(tx: Tx, orgId: string, id: string, label: string): Promise<boolean> {
  const rows = await tx
    .update(posTabletPairings)
    .set({ label })
    .where(and(eq(posTabletPairings.orgId, orgId), eq(posTabletPairings.id, id), isNull(posTabletPairings.revokedAt)))
    .returning({ id: posTabletPairings.id });
  return rows.length === 1;
}

/** T-755 S1: `revoked_at` is the database's clock, like `paired_at`, so a replace made in one transaction stamps the old row and the new one alike (the carry-over rule compares them). */
export async function revoke(tx: Tx, orgId: string, id: string, revokedBy: string, reason: string): Promise<void> {
  await tx
    .update(posTabletPairings)
    .set({ revokedAt: sql`now()`, revokedBy, revokeReason: reason })
    .where(and(eq(posTabletPairings.orgId, orgId), eq(posTabletPairings.id, id), isNull(posTabletPairings.revokedAt)));
}

/**
 * Stamps `last_used_at` and says whether the pairing was still live. ⚠️ The UPDATE takes the row lock that un-pair and replace also take
 * (they revoke the row BEFORE ending its sessions), so a sign-in racing a revoke either commits first (and the revoke then ends its
 * session) or sees the row revoked here and must refuse — the caller calls this BEFORE `issue()` and throws on `false`.
 */
export async function touchLastUsed(tx: Tx, orgId: string, id: string): Promise<boolean> {
  const rows = await tx
    .update(posTabletPairings)
    .set({ lastUsedAt: sql`now()` })
    .where(and(eq(posTabletPairings.orgId, orgId), eq(posTabletPairings.id, id), isNull(posTabletPairings.revokedAt)))
    .returning({ id: posTabletPairings.id });
  return rows.length === 1;
}

/** Live and past pairings of the given stores, newest first. */
export async function listForStores(tx: Tx, orgId: string, storeIds: readonly string[]): Promise<PairingRow[]> {
  if (storeIds.length === 0) return [];
  const rows = await tx
    .select(listCols)
    .from(posTabletPairings)
    .innerJoin(persons, eq(persons.id, posTabletPairings.pairedBy))
    .where(and(eq(posTabletPairings.orgId, orgId), sql`${posTabletPairings.storeId} in (${sql.join(storeIds.map((s) => sql`${s}::uuid`), sql`, `)})`))
    .orderBy(desc(posTabletPairings.pairedAt));
  return rows as PairingRow[];
}

/** T-766 S1: the number the NEXT tablet of this store would get (a plain read, for the page's pre-filled name "Tablet 3"; the insert asks again under the store lock). */
export async function nextTabletNo(tx: Tx, orgId: string, storeId: string): Promise<number> {
  const [row] = await tx
    .select({ n: sql<number>`coalesce(max(${posTabletPairings.tabletNo}), 0) + 1` })
    .from(posTabletPairings)
    .where(and(eq(posTabletPairings.orgId, orgId), eq(posTabletPairings.storeId, storeId)));
  return Number(row!.n); // ! is safe: an aggregate always returns one row
}
