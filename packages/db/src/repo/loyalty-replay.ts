/**
 * T-734 S5 - what the v1 replay of loyalty needs beyond the S1 repo (`loyalty.ts`). docs/tasks/734-loyalty-c8.md "S5 - Replay kinds".
 * The only place SQL is written for it. The replay actor is a STAFF principal: it makes the person, the phone identity and the member itself (the diner role's definer functions are the diner's).
 *
 * Nothing here deletes a ledger row or a member: the ledger is append-only by trigger and the app role has no DELETE on members, rewards or redemptions. A wipe is therefore SOFT: it appends
 * a correcting row, anonymises the member (the S1 delete), withdraws the reward, cancels the code. Every row the replay made carries `replay_link_id` / a link, so "made by the replay" is provable.
 */
import { sql } from 'drizzle-orm';
import type { Tx } from '../client';
import type { Decimal } from '@shareat/core/money';
import type { LoyaltyLedgerKind, LoyaltyRedemptionStatus, LoyaltyRewardKind } from '../../schema/loyalty';

type Row = Record<string, unknown>;
const rowsOf = (r: unknown): Row[] => r as Row[];
const iso = (v: Date | null): string | null => (v ? v.toISOString() : null);

export async function addPhoneIdentity(tx: Tx, personId: string, phone: string): Promise<void> {
  await tx.execute(sql`insert into person_identities (person_id, kind, value) values (${personId}, 'phone', ${phone})`);
}

/** True when ANY person already holds this phone (the identity is unique across the system). */
export async function phoneIdentityTaken(tx: Tx, phone: string): Promise<boolean> {
  return rowsOf(await tx.execute(sql`select 1 from person_identities where kind = 'phone' and lower(btrim(value)) = lower(btrim(${phone})) limit 1`)).length > 0;
}

export async function insertReplayMember(
  tx: Tx,
  o: { orgId: string; personId: string; name: string; email: string | null; address: string | null; birthday: string | null; source: 'v1_replay' | 'v1_legacy_unclaimed' },
): Promise<string> {
  const [r] = rowsOf(
    await tx.execute(sql`insert into loyalty_members (org_id, person_id, display_name, email, address, birthday, source)
      values (${o.orgId}, ${o.personId}, ${o.name}, ${o.email}, ${o.address}, ${o.birthday}::date, ${o.source}) returning id`),
  );
  return String(r!.id);
}

/** A changed v1 profile: the replay's own members only, and an active one. A member who has signed up in v2 is no longer the replay's to edit. */
export async function updateReplayMember(tx: Tx, o: { orgId: string; memberId: string; name: string; email: string | null; address: string | null; birthday: string | null }): Promise<boolean> {
  const rows = rowsOf(
    await tx.execute(sql`update loyalty_members set display_name = ${o.name}, email = ${o.email}, address = ${o.address}, birthday = ${o.birthday}::date
      where org_id = ${o.orgId} and id = ${o.memberId} and status = 'active' and source in ('v1_replay','v1_legacy_unclaimed') and consented_at is null returning id`),
  );
  return rows.length === 1;
}

/** Carries a v1 bcrypt hash over, only while the member has no v2 password of their own. */
export async function saveReplayBcrypt(tx: Tx, o: { orgId: string; memberId: string; bcryptHash: string }): Promise<void> {
  await tx.execute(sql`insert into loyalty_member_logins (member_id, org_id, password_hash, v1_bcrypt_hash, must_change, set_at)
    values (${o.memberId}, ${o.orgId}, null, ${o.bcryptHash}, false, now())
    on conflict (member_id) do update set v1_bcrypt_hash = excluded.v1_bcrypt_hash where loyalty_member_logins.password_hash is null`);
}

export interface ReplayRedemptionInput {
  readonly orgId: string;
  readonly memberId: string;
  readonly rewardId: string;
  readonly rewardName: string;
  readonly pointsCost: number;
  readonly rewardKind: LoyaltyRewardKind;
  readonly rewardValue: Decimal<'12,2'>;
  readonly code: string;
  readonly storeId: string;
  readonly sessionId: string;
  readonly status: LoyaltyRedemptionStatus;
  readonly expiresAt: Date;
  readonly createdAt: Date;
  readonly appliedAt: Date | null;
  readonly appliedBy: string | null;
  readonly discountCentavos: number | null;
  readonly spentAt: Date | null;
  readonly receiptId: string | null;
  readonly endedAt: Date | null;
}

export async function insertReplayRedemption(tx: Tx, o: ReplayRedemptionInput): Promise<string> {
  const [r] = rowsOf(
    await tx.execute(sql`insert into loyalty_redemptions (org_id, member_id, reward_id, reward_name, points_cost, reward_kind, reward_value, code, store_id, session_id, status, expires_at, created_at,
        applied_at, applied_by, discount_centavos, spent_at, receipt_id, ended_at)
      values (${o.orgId}, ${o.memberId}, ${o.rewardId}, ${o.rewardName}, ${o.pointsCost}, ${o.rewardKind}, ${o.rewardValue}, ${o.code}, ${o.storeId}, ${o.sessionId}, ${o.status},
        ${iso(o.expiresAt)}::timestamptz, ${iso(o.createdAt)}::timestamptz, ${iso(o.appliedAt)}::timestamptz, ${o.appliedBy}, ${o.discountCentavos}, ${iso(o.spentAt)}::timestamptz, ${o.receiptId}, ${iso(o.endedAt)}::timestamptz)
      returning id`),
  );
  return String(r!.id);
}

/** A changed v1 code: only the columns the app role may update (the status and what the apply and the payment wrote). */
export async function updateReplayRedemption(tx: Tx, o: Pick<ReplayRedemptionInput, 'orgId' | 'status' | 'appliedAt' | 'appliedBy' | 'discountCentavos' | 'spentAt' | 'receiptId' | 'endedAt'> & { id: string }): Promise<void> {
  await tx.execute(sql`update loyalty_redemptions set status = ${o.status}, applied_at = ${iso(o.appliedAt)}::timestamptz, applied_by = ${o.appliedBy}, discount_centavos = ${o.discountCentavos},
      spent_at = ${iso(o.spentAt)}::timestamptz, receipt_id = ${o.receiptId}, ended_at = ${iso(o.endedAt)}::timestamptz where org_id = ${o.orgId} and id = ${o.id}`);
}

export async function getRedemptionStatus(tx: Tx, orgId: string, id: string): Promise<{ memberId: string; status: LoyaltyRedemptionStatus } | undefined> {
  const [r] = rowsOf(await tx.execute(sql`select member_id, status from loyalty_redemptions where org_id = ${orgId} and id = ${id}`));
  return r ? { memberId: String(r.member_id), status: r.status as LoyaltyRedemptionStatus } : undefined;
}

/** True when a HELD code with these six characters already exists in the organisation (a v1 code that collides with a live v2 one is refused, never overwritten). */
export async function heldCodeExists(tx: Tx, orgId: string, code: string, exceptId?: string): Promise<boolean> {
  return rowsOf(await tx.execute(sql`select 1 from loyalty_redemptions where org_id = ${orgId} and code = ${code} and status = 'held' and (${exceptId ?? null}::uuid is null or id <> ${exceptId ?? null}::uuid) limit 1`)).length > 0;
}

/** A reward the replay withdrew earlier (inactive, made by the replay actor, no live link) with the same name, cost and kind: a re-replay reuses it instead of piling up duplicates. */
export async function findWithdrawnReward(tx: Tx, orgId: string, by: string, name: string, pointsCost: number, kind: LoyaltyRewardKind): Promise<string | null> {
  const [r] = rowsOf(
    await tx.execute(sql`select r.id from loyalty_rewards r where r.org_id = ${orgId} and r.created_by = ${by} and r.active = false and r.name = ${name} and r.points_cost = ${pointsCost} and r.kind = ${kind}
      and not exists (select 1 from v1_replay_links l where l.org_id = r.org_id and l.v2_table = 'loyalty_rewards' and l.v2_id = r.id)
      order by r.created_at limit 1`),
  );
  return r ? String(r.id) : null;
}

/** Whose earn row holds this receipt: none, the replay's (a wipe's soft leftover, still on the ledger), or v2's own. */
export async function earnHolderOfReceipt(tx: Tx, orgId: string, receiptId: string): Promise<'none' | 'replay' | 'native'> {
  const [r] = rowsOf(await tx.execute(sql`select (replay_link_id is not null) as replayed from loyalty_ledger where org_id = ${orgId} and receipt_id = ${receiptId} and kind = 'earn' limit 1`));
  return !r ? 'none' : r.replayed === true ? 'replay' : 'native';
}

/**
 * The points the REPLAY wrote for a member (every ledger row that carries a replay link: v1_opening, the v1 entries, v1_sync, a wipe's compensation). The settle step compares v1's balance with
 * THIS, never with the whole balance: points v2 earned or spent itself (no replay link) are v2's own and are never offset (audit C2).
 */
export async function replayBalanceOf(tx: Tx, orgId: string, memberId: string): Promise<number> {
  const [r] = rowsOf(await tx.execute(sql`select coalesce(sum(points), 0) as bal from loyalty_ledger where org_id = ${orgId} and member_id = ${memberId} and replay_link_id is not null`));
  return Number(r!.bal);
}

/** Who made the reward (the replay actor, for a replayed one). */
export async function rewardMaker(tx: Tx, orgId: string, id: string): Promise<string | null> {
  const [r] = rowsOf(await tx.execute(sql`select created_by from loyalty_rewards where org_id = ${orgId} and id = ${id}`));
  return r ? String(r.created_by) : null;
}

export async function getLedgerRow(tx: Tx, orgId: string, id: string): Promise<{ memberId: string; kind: LoyaltyLedgerKind; points: number } | undefined> {
  const [r] = rowsOf(await tx.execute(sql`select member_id, kind, points from loyalty_ledger where org_id = ${orgId} and id = ${id}`));
  return r ? { memberId: String(r.member_id), kind: r.kind as LoyaltyLedgerKind, points: Number(r.points) } : undefined;
}

/** Whether the person holds any active role (a replay-made person never does; a wipe leaves one that does). */
export async function personHoldsRole(tx: Tx, orgId: string, personId: string): Promise<boolean> {
  return rowsOf(await tx.execute(sql`select 1 from person_roles where person_id = ${personId} and revoked_at is null limit 1`)).length > 0;
}

/**
 * Ruling 14: anything v2 wrote itself - a ledger row with no replay link (an earn, a spend, an adjustment), a code made for a real table session (a replayed code names a session v2 never had), a card
 * linked to a bill. Read ONCE before a wipe starts: a wipe removes the replay's own links as it goes, so the count must not be asked again halfway.
 */
export async function nativeRowCounts(tx: Tx, orgId: string): Promise<{ ledger: number; redemptions: number; links: number }> {
  const [r] = rowsOf(
    await tx.execute(sql`select
      (select count(*) from loyalty_ledger where org_id = ${orgId} and replay_link_id is null) as ledger,
      (select count(*) from loyalty_redemptions x where x.org_id = ${orgId} and exists (select 1 from table_sessions s where s.id = x.session_id)) as redemptions,
      (select count(*) from loyalty_session_links where org_id = ${orgId}) as links`),
  );
  return { ledger: Number(r!.ledger), redemptions: Number(r!.redemptions), links: Number(r!.links) };
}

export interface ReplayLoyaltyTotals {
  readonly count: number;
  /** Integer points as text. */
  readonly points: string;
  /** Members: how many `v1_sync` rows the replay had to add (amber). */
  readonly synced: number;
}

/** What v2 holds for each replayed loyalty kind, for the match page: only what the replay landed (link state landed) and is still live. A member's points are the REPLAY's rows only: v2's own earns are not v1's to match (audit C2). */
export async function replayLoyaltyTotals(tx: Tx, orgId: string, kind: string): Promise<ReplayLoyaltyTotals> {
  if (kind === 'loyalty_reward') {
    const [r] = rowsOf(
      await tx.execute(sql`select count(*) as c, coalesce(sum(x.points_cost), 0) as p
        from v1_replay_links l join loyalty_rewards x on x.id = l.v2_id and x.org_id = l.org_id
        where l.org_id = ${orgId} and l.kind = 'loyalty_reward' and l.state = 'landed' and x.active`),
    );
    return { count: Number(r!.c), points: String(r!.p), synced: 0 };
  }
  if (kind === 'loyalty_member') {
    const [r] = rowsOf(
      await tx.execute(sql`select count(*) as c,
          coalesce(sum((select coalesce(sum(g.points), 0) from loyalty_ledger g where g.org_id = m.org_id and g.member_id = m.id and g.replay_link_id is not null)), 0) as p,
          coalesce(sum((select count(*) from loyalty_ledger g where g.org_id = m.org_id and g.member_id = m.id and g.kind = 'v1_sync')), 0) as s
        from v1_replay_links l join loyalty_members m on m.id = l.v2_id and m.org_id = l.org_id
        where l.org_id = ${orgId} and l.kind = 'loyalty_member' and l.state = 'landed' and m.status = 'active'`),
    );
    return { count: Number(r!.c), points: String(r!.p), synced: Number(r!.s) };
  }
  if (kind === 'loyalty_ledger') {
    const [r] = rowsOf(
      await tx.execute(sql`select count(*) as c, coalesce(sum(g.points), 0) as p
        from v1_replay_links l join loyalty_ledger g on g.id = l.v2_id and g.org_id = l.org_id
        where l.org_id = ${orgId} and l.kind = 'loyalty_ledger' and l.state = 'landed'`),
    );
    return { count: Number(r!.c), points: String(r!.p), synced: 0 };
  }
  if (kind === 'loyalty_redemption') {
    // Stored status, not the derived expiry: a v1 code stays `active` until v1 sweeps it, and the match must not drift as the clock passes.
    const [r] = rowsOf(
      await tx.execute(sql`select count(*) as c,
          coalesce(sum(case when x.status = 'held' or (x.status = 'applied' and x.spent_at is null) then x.points_cost else 0 end), 0) as p
        from v1_replay_links l join loyalty_redemptions x on x.id = l.v2_id and x.org_id = l.org_id
        where l.org_id = ${orgId} and l.kind = 'loyalty_redemption' and l.state = 'landed'`),
    );
    return { count: Number(r!.c), points: String(r!.p), synced: 0 };
  }
  const [r] = rowsOf(await tx.execute(sql`select count(*) as c from v1_replay_links l where l.org_id = ${orgId} and l.kind = ${kind} and l.state = 'landed'`));
  return { count: Number(r!.c), points: '0', synced: 0 };
}
