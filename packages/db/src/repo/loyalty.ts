/**
 * T-734 (migration 0335) - the only place SQL is written for loyalty: members, sign-in secrets and attempt counters, rewards, store switches, redemption codes, the points
 * ledger and the card linked to a bill. docs/tasks/734-loyalty-c8.md.
 *
 * Every function filters by org explicitly as well as by RLS. Times are the DATABASE's clock (`now()`). THE BALANCE IS NEVER STORED: `balanceOf` is SUM(loyalty_ledger.points);
 * held points are `heldOf` (held codes not yet expired, plus applied codes not yet paid); expiry of a held code is derived here, never stored. No function logs a phone or a code.
 */
import { sql } from 'drizzle-orm';
import type { Decimal } from '@shareat/core/money';
import { decimal } from '@shareat/core/money';
import type { Tx } from '../client';
import type { LoyaltyLedgerKind, LoyaltyLinkBy, LoyaltyMemberSource, LoyaltyRedemptionStatus, LoyaltyRewardKind } from '../../schema/loyalty';
import { recordGone } from './record-gone';

type Row = Record<string, unknown>;
const rowsOf = (r: unknown): Row[] => r as Row[];
const d = (v: unknown): Date => new Date(v as string | Date);
const dn = (v: unknown): Date | null => (v == null ? null : d(v));
const sn = (v: unknown): string | null => (v == null ? null : String(v));

// ---------------------------------------------------------------------------------------------------------------------
// Members
// ---------------------------------------------------------------------------------------------------------------------
export interface MemberRow {
  readonly id: string;
  readonly orgId: string;
  readonly personId: string;
  readonly displayName: string;
  readonly email: string | null;
  readonly address: string | null;
  readonly birthday: string | null;
  readonly consentedAt: Date | null;
  readonly consentVersion: string | null;
  readonly status: 'active' | 'deleted';
  readonly source: LoyaltyMemberSource;
  readonly lastActivityAt: Date;
  readonly createdAt: Date;
  /** The phone identity (null once deleted). */
  readonly phone: string | null;
}

const memberOf = (r: Row): MemberRow => ({
  id: String(r.id),
  orgId: String(r.org_id),
  personId: String(r.person_id),
  displayName: String(r.display_name),
  email: sn(r.email),
  address: sn(r.address),
  birthday: r.birthday == null ? null : String(r.birthday).slice(0, 10),
  consentedAt: dn(r.consented_at),
  consentVersion: sn(r.consent_version),
  status: r.status as MemberRow['status'],
  source: r.source as LoyaltyMemberSource,
  lastActivityAt: d(r.last_activity_at),
  createdAt: d(r.created_at),
  phone: sn(r.phone),
});

const MEMBER_SELECT = sql`
  select m.id, m.org_id, m.person_id, m.display_name, m.email, m.address, m.birthday::text as birthday, m.consented_at, m.consent_version, m.status, m.source, m.last_activity_at, m.created_at,
         (select pi.value from person_identities pi where pi.person_id = m.person_id and pi.kind = 'phone' limit 1) as phone
    from loyalty_members m`;

/** Serialises everything that makes or looks up one phone's member inside a transaction (two sign-ups of one number queue; the second finds the first). */
export async function lockPhone(tx: Tx, orgId: string, phone: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(734001, hashtext(${orgId + ':' + phone}))`);
}

/** Serialises the attempt counters of one key (phone or address) inside a transaction: a burst of parallel sign-ins queues here, so each reads the state the one before it left. */
export async function lockAttemptKey(tx: Tx, orgId: string, kind: 'phone' | 'ip', keyHash: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(734002, hashtext(${orgId + ':' + kind + ':' + keyHash}))`);
}

/**
 * Serialises the claims of one reward: two codes racing for the last claim under a store cap queue here, so the second counts the first. An advisory lock, not `select ... for update`:
 * the diner role may only SELECT loyalty_rewards (migration 0336), and a row lock needs the UPDATE privilege on the table.
 */
export async function lockRewardClaims(tx: Tx, orgId: string, rewardId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(734003, hashtext(${orgId + ':' + rewardId}))`);
}

/** The member holding this normalised phone (an identity of kind phone), in this org. Deleted members have no phone, so they are never found. */
export async function findMemberByPhone(tx: Tx, orgId: string, phone: string, lock = false): Promise<MemberRow | undefined> {
  const [r] = rowsOf(
    await tx.execute(sql`${MEMBER_SELECT} where m.org_id = ${orgId}
      and exists (select 1 from person_identities pi where pi.person_id = m.person_id and pi.kind = 'phone' and lower(btrim(pi.value)) = lower(btrim(${phone})))
      ${lock ? sql`for update of m` : sql``}`),
  );
  return r ? memberOf(r) : undefined;
}

export async function getMember(tx: Tx, orgId: string, id: string, lock = false): Promise<MemberRow | undefined> {
  const [r] = rowsOf(await tx.execute(sql`${MEMBER_SELECT} where m.org_id = ${orgId} and m.id = ${id} ${lock ? sql`for update of m` : sql``}`));
  return r ? memberOf(r) : undefined;
}

// ---------------------------------------------------------------------------------------------------------------------
// The diner's sign-up / sign-in, through the five SECURITY DEFINER functions of migration 0336 (the role itself can neither read a member it is not yet
// signed in as nor insert one). Each refuses unless the route set the sign-in mode; each works in the caller's own organisation only.
// ---------------------------------------------------------------------------------------------------------------------
export interface SignInLookup {
  readonly memberId: string;
  readonly personId: string;
  readonly displayName: string;
  readonly status: 'active' | 'deleted';
  readonly source: LoyaltyMemberSource;
  readonly consented: boolean;
  readonly hasLogin: boolean;
  /** Null for a deleted member or one with no sign-in. */
  readonly passwordHash: string | null;
  readonly mustChange: boolean;
  /** The password epoch (microseconds as text) the member's cookie must carry. */
  readonly epoch: string | null;
}

/** The member holding this normalised phone, with only what sign-in / sign-up needs. `lock` takes the row lock (sign-up). */
export async function dinerSignInLookup(tx: Tx, phone: string, lock = false): Promise<SignInLookup | undefined> {
  const [r] = rowsOf(await tx.execute(sql`select * from loyalty_diner_signin_lookup(${phone}, ${lock})`));
  return r
    ? { memberId: String(r.o_member_id), personId: String(r.o_person_id), displayName: String(r.o_display_name), status: r.o_status as SignInLookup['status'], source: r.o_source as LoyaltyMemberSource,
        consented: r.o_consented === true, hasLogin: r.o_has_login === true, passwordHash: sn(r.o_password_hash), mustChange: r.o_must_change === true, epoch: sn(r.o_epoch) }
    : undefined;
}

/** True when a person of THIS organisation (a member, staff, anyone) holds this phone identity (migration 0342: scoped to the org; the identity index stays global and refuses a cross-org duplicate with 23505). */
export async function dinerPhoneTaken(tx: Tx, phone: string): Promise<boolean> {
  const [r] = rowsOf(await tx.execute(sql`select loyalty_diner_phone_taken(${phone}) as taken`));
  return r?.taken === true;
}

/** Person + phone identity + member + first login in one step; returns the member and its password epoch. */
export async function dinerSignUp(
  tx: Tx,
  o: { name: string; phone: string; email: string | null; address: string | null; birthday: string | null; consentVersion: string; passwordHash: string },
): Promise<{ memberId: string; epoch: string }> {
  const [r] = rowsOf(
    await tx.execute(sql`select * from loyalty_diner_sign_up(${o.name}, ${o.phone}, ${o.email}, ${o.address}, ${o.birthday}::date, ${o.consentVersion}, ${o.passwordHash})`),
  );
  return { memberId: String(r!.o_member_id), epoch: String(r!.o_epoch) };
}

/** A parked v1 member with no sign-in yet gets its first one (the legacy claim); the function re-checks that this member holds `phone`. Returns the password epoch. */
export async function dinerClaim(tx: Tx, memberId: string, phone: string, passwordHash: string, consentVersion: string): Promise<string> {
  const [r] = rowsOf(await tx.execute(sql`select loyalty_diner_claim(${memberId}::uuid, ${passwordHash}, ${consentVersion}, ${phone}) as epoch`));
  return String(r!.epoch);
}

/** A successful sign-in resets the 3-year clock (the diner cannot update a member it is not yet signed in as, so this is a function). */
export async function dinerSignInOk(tx: Tx, memberId: string): Promise<void> {
  await tx.execute(sql`select loyalty_diner_sign_in_ok(${memberId}::uuid)`);
}

/** The v1 bcrypt hash of an active member with no v2 password yet (null otherwise). Definer function: the diner is not yet signed in as this member. */
export async function dinerV1Hash(tx: Tx, memberId: string): Promise<string | null> {
  const [r] = rowsOf(await tx.execute(sql`select loyalty_diner_v1_hash(${memberId}::uuid) as h`));
  return sn(r?.h);
}

/** Swap the v1 bcrypt hash for the v2 scrypt one and start a new password epoch. Returns the epoch, or null when the v1 hash was no longer the one checked. */
export async function dinerUpgradeV1(tx: Tx, memberId: string, v1Hash: string, passwordHash: string): Promise<string | null> {
  const [r] = rowsOf(await tx.execute(sql`select loyalty_diner_upgrade_v1(${memberId}::uuid, ${v1Hash}, ${passwordHash}) as epoch`));
  return sn(r?.epoch);
}

/** Any earn, spend, sign-in or visit resets the 3-year clock. */
export async function touchActivity(tx: Tx, orgId: string, memberId: string): Promise<void> {
  await tx.execute(sql`update loyalty_members set last_activity_at = now() where org_id = ${orgId} and id = ${memberId}`);
}

/** Deleting a member erases the profile and the phone (the identity row), keeps the shell so audit rows still resolve. The caller removes the ledger-side links first. */
export async function anonymiseMember(tx: Tx, orgId: string, memberId: string, personId: string): Promise<void> {
  await tx.execute(sql`delete from person_identities where person_id = ${personId} and kind = 'phone'`);
  await tx.execute(sql`update persons set display_name = 'Deleted member' where org_id = ${orgId} and id = ${personId}`);
  await tx.execute(sql`update loyalty_members set status = 'deleted', display_name = '', email = null, address = null, birthday = null, deleted_at = now() where org_id = ${orgId} and id = ${memberId}`);
}

export interface MemberListRow {
  readonly member: MemberRow;
  readonly balance: number;
  readonly held: number;
}

/** Members by phone digits or name (≥ 2 characters), balances alongside. `q` empty lists the most recently active. */
export async function searchMembers(tx: Tx, orgId: string, q: string, limit: number): Promise<MemberListRow[]> {
  const digits = q.replace(/\D/g, '');
  const filter =
    q.trim() === ''
      ? sql`true`
      : digits.length >= 3 && /^[\d\s()+-]+$/.test(q)
        ? sql`exists (select 1 from person_identities pi where pi.person_id = m.person_id and pi.kind = 'phone' and regexp_replace(pi.value, '\\D', '', 'g') like ${'%' + digits + '%'})`
        : sql`lower(m.display_name) like ${'%' + q.trim().toLowerCase().replace(/[\\%_]/g, (c) => '\\' + c) + '%'}`;
  const rows = rowsOf(
    await tx.execute(sql`${MEMBER_SELECT} where m.org_id = ${orgId} and m.status = 'active' and ${filter} order by m.last_activity_at desc limit ${limit}`),
  );
  const out: MemberListRow[] = [];
  for (const r of rows) {
    const member = memberOf(r);
    out.push({ member, balance: await balanceOf(tx, orgId, member.id), held: await heldOf(tx, orgId, member.id) });
  }
  return out;
}

export interface LoyaltySummary {
  readonly members: number;
  readonly pointsOutstanding: number;
  readonly earnedThisMonth: number;
  readonly redeemedThisMonth: number;
  /** Pesos of rewards applied to paid bills this month (what 4910 is booked with), in centavos. */
  readonly discountCentavosThisMonth: number;
}

export async function summary(tx: Tx, orgId: string, monthStart: Date): Promise<LoyaltySummary> {
  const [r] = rowsOf(
    await tx.execute(sql`select
        (select count(*) from loyalty_members where org_id = ${orgId} and status = 'active') as members,
        (select coalesce(sum(points), 0) from loyalty_ledger where org_id = ${orgId}) as outstanding,
        (select coalesce(sum(points), 0) from loyalty_ledger where org_id = ${orgId} and kind = 'earn' and created_at >= ${monthStart.toISOString()}::timestamptz) as earned,
        (select coalesce(-sum(points), 0) from loyalty_ledger where org_id = ${orgId} and kind = 'redeem' and created_at >= ${monthStart.toISOString()}::timestamptz) as redeemed,
        (select coalesce(sum(discount_centavos), 0) from loyalty_redemptions where org_id = ${orgId} and status = 'applied' and spent_at >= ${monthStart.toISOString()}::timestamptz) as discount`),
  );
  return {
    members: Number(r!.members),
    pointsOutstanding: Number(r!.outstanding),
    earnedThisMonth: Number(r!.earned),
    redeemedThisMonth: Number(r!.redeemed),
    discountCentavosThisMonth: Number(r!.discount),
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Sign-in secrets and attempt counters
// ---------------------------------------------------------------------------------------------------------------------
export interface LoginRow {
  readonly memberId: string;
  readonly passwordHash: string | null;
  readonly v1BcryptHash: string | null;
  readonly mustChange: boolean;
  /** The password epoch: when the secret was last set (microseconds as text). A cookie from before it is refused. */
  readonly epoch: string;
}

export async function getLogin(tx: Tx, orgId: string, memberId: string): Promise<LoginRow | undefined> {
  const [r] = rowsOf(await tx.execute(sql`select member_id, password_hash, v1_bcrypt_hash, must_change, ((extract(epoch from set_at) * 1000000)::bigint)::text as epoch from loyalty_member_logins where org_id = ${orgId} and member_id = ${memberId}`));
  return r ? { memberId: String(r.member_id), passwordHash: sn(r.password_hash), v1BcryptHash: sn(r.v1_bcrypt_hash), mustChange: r.must_change === true, epoch: String(r.epoch) } : undefined;
}

export async function saveLogin(tx: Tx, o: { orgId: string; memberId: string; passwordHash: string; mustChange: boolean }): Promise<void> {
  await tx.execute(sql`insert into loyalty_member_logins (member_id, org_id, password_hash, v1_bcrypt_hash, must_change, set_at)
    values (${o.memberId}, ${o.orgId}, ${o.passwordHash}, null, ${o.mustChange}, now())
    on conflict (member_id) do update set password_hash = excluded.password_hash, v1_bcrypt_hash = null, must_change = excluded.must_change, set_at = now()`);
}

/** The signed-in member's own password change: a plain UPDATE (the diner role has no INSERT on logins) that also starts a new password epoch. Returns the new epoch. */
export async function updateOwnLogin(tx: Tx, o: { orgId: string; memberId: string; passwordHash: string; mustChange: boolean }): Promise<string> {
  const [r] = rowsOf(
    await tx.execute(sql`update loyalty_member_logins set password_hash = ${o.passwordHash}, v1_bcrypt_hash = null, must_change = ${o.mustChange}, set_at = now()
      where org_id = ${o.orgId} and member_id = ${o.memberId} returning ((extract(epoch from set_at) * 1000000)::bigint)::text as epoch`),
  );
  if (!r) throw recordGone('updateOwnLogin: no login row', 'member sign-in');
  return String(r.epoch);
}

/** T-760 S-15: ends every session cookie the member holds by starting a new password epoch (`set_at` moves; the password and the flags do not). */
export async function endSessions(tx: Tx, orgId: string, memberId: string): Promise<void> {
  await tx.execute(sql`update loyalty_member_logins set set_at = now() where org_id = ${orgId} and member_id = ${memberId}`);
}

export async function deleteLogin(tx: Tx, orgId: string, memberId: string): Promise<void> {
  await tx.execute(sql`delete from loyalty_member_logins where org_id = ${orgId} and member_id = ${memberId}`);
}

export interface AttemptState {
  readonly lockedUntil: Date | null;
  /** Seconds the lock still has to run (database clock), 0 when not locked. */
  readonly lockedSeconds: number;
}

export async function attemptState(tx: Tx, orgId: string, kind: 'phone' | 'ip', keyHash: string): Promise<AttemptState> {
  const [r] = rowsOf(
    await tx.execute(sql`select locked_until, greatest(0, ceil(extract(epoch from (locked_until - now()))))::int as secs from loyalty_login_attempts
      where org_id = ${orgId} and kind = ${kind} and key_hash = ${keyHash}`),
  );
  const secs = r?.secs == null ? 0 : Number(r.secs);
  return { lockedUntil: r ? dn(r.locked_until) : null, lockedSeconds: secs };
}

/**
 * One wrong password. Inside the window the count goes up; at `max` the key is paused for `pauseSeconds`. A key that is ALREADY paused is left alone (a miss must not extend or reset it:
 * the DEF lock-clobber lesson from pin_attempt_throttle). Atomic in one statement.
 */
export async function recordMiss(tx: Tx, orgId: string, kind: 'phone' | 'ip', keyHash: string, rule: { max: number; windowSeconds: number; pauseSeconds: number }): Promise<void> {
  await tx.execute(sql`
    insert into loyalty_login_attempts (org_id, kind, key_hash, fail_count, window_started_at, locked_until, updated_at)
    values (${orgId}, ${kind}, ${keyHash}, 1, now(), case when 1 >= ${rule.max} then now() + make_interval(secs => ${rule.pauseSeconds}) end, now())
    on conflict (org_id, kind, key_hash) do update set
      fail_count = case when loyalty_login_attempts.window_started_at is null or loyalty_login_attempts.window_started_at < now() - make_interval(secs => ${rule.windowSeconds}) or loyalty_login_attempts.locked_until <= now() then 1 else loyalty_login_attempts.fail_count + 1 end,
      window_started_at = case when loyalty_login_attempts.window_started_at is null or loyalty_login_attempts.window_started_at < now() - make_interval(secs => ${rule.windowSeconds}) or loyalty_login_attempts.locked_until <= now() then now() else loyalty_login_attempts.window_started_at end,
      locked_until = case
        when (case when loyalty_login_attempts.window_started_at is null or loyalty_login_attempts.window_started_at < now() - make_interval(secs => ${rule.windowSeconds}) or loyalty_login_attempts.locked_until <= now() then 1 else loyalty_login_attempts.fail_count + 1 end) >= ${rule.max}
          then now() + make_interval(secs => ${rule.pauseSeconds})
        else null end,
      updated_at = now()
    where loyalty_login_attempts.locked_until is null or loyalty_login_attempts.locked_until <= now()`);
}

export async function clearAttempts(tx: Tx, orgId: string, kind: 'phone' | 'ip', keyHash: string): Promise<void> {
  await tx.execute(sql`delete from loyalty_login_attempts where org_id = ${orgId} and kind = ${kind} and key_hash = ${keyHash}`);
}

// ---------------------------------------------------------------------------------------------------------------------
// Rewards, per-store offer, per-store switch
// ---------------------------------------------------------------------------------------------------------------------
export interface RewardRow {
  readonly id: string;
  readonly orgId: string;
  readonly name: string;
  readonly description: string | null;
  readonly pointsCost: number;
  readonly kind: LoyaltyRewardKind;
  /** Pesos (fixed) or a percent 1-100, as text with two decimals. numeric(12,2): branded so no unparsed string reaches the column (T-371). */
  readonly value: Decimal<'12,2'>;
  readonly active: boolean;
  readonly sortOrder: number;
  readonly imageFileId: string | null;
  readonly maxPerVisit: number;
  readonly maxClaimsPerStore: number | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

const rewardOf = (r: Row): RewardRow => ({
  id: String(r.id),
  orgId: String(r.org_id),
  name: String(r.name),
  description: sn(r.description),
  pointsCost: Number(r.points_cost),
  kind: r.kind as LoyaltyRewardKind,
  value: decimal(String(r.value), '12,2'),
  active: r.active === true,
  sortOrder: Number(r.sort_order),
  imageFileId: sn(r.image_file_id),
  maxPerVisit: Number(r.max_per_visit),
  maxClaimsPerStore: r.max_claims_per_store == null ? null : Number(r.max_claims_per_store),
  createdAt: d(r.created_at),
  updatedAt: d(r.updated_at),
});

/** Explicit columns: the diner role may not read `created_by` (a staff id), so no query here is `select *`. */
const REWARD_COLS = sql`id, org_id, name, description, points_cost, kind, value, active, sort_order, image_file_id, max_per_visit, max_claims_per_store, created_at, updated_at`;

export async function listRewards(tx: Tx, orgId: string): Promise<RewardRow[]> {
  return rowsOf(await tx.execute(sql`select ${REWARD_COLS} from loyalty_rewards where org_id = ${orgId} order by active desc, sort_order, points_cost, created_at, id`)).map(rewardOf);
}

export async function getReward(tx: Tx, orgId: string, id: string, lock = false): Promise<RewardRow | undefined> {
  const [r] = rowsOf(await tx.execute(sql`select ${REWARD_COLS} from loyalty_rewards where org_id = ${orgId} and id = ${id} ${lock ? sql`for update` : sql``}`));
  return r ? rewardOf(r) : undefined;
}

export interface RewardInput {
  readonly name: string;
  readonly description: string | null;
  readonly pointsCost: number;
  readonly kind: LoyaltyRewardKind;
  readonly value: Decimal<'12,2'>;
  readonly active: boolean;
  readonly sortOrder: number;
  readonly imageFileId: string | null;
  readonly maxPerVisit: number;
  readonly maxClaimsPerStore: number | null;
}

export async function insertReward(tx: Tx, orgId: string, by: string, rw: RewardInput): Promise<string> {
  const [r] = rowsOf(
    await tx.execute(sql`insert into loyalty_rewards (org_id, name, description, points_cost, kind, value, active, sort_order, image_file_id, max_per_visit, max_claims_per_store, created_by)
      values (${orgId}, ${rw.name}, ${rw.description}, ${rw.pointsCost}, ${rw.kind}, ${rw.value}, ${rw.active}, ${rw.sortOrder}, ${rw.imageFileId}, ${rw.maxPerVisit}, ${rw.maxClaimsPerStore}, ${by}) returning id`),
  );
  return String(r!.id);
}

export async function updateReward(tx: Tx, orgId: string, id: string, rw: RewardInput): Promise<void> {
  await tx.execute(sql`update loyalty_rewards set name = ${rw.name}, description = ${rw.description}, points_cost = ${rw.pointsCost}, kind = ${rw.kind}, value = ${rw.value}, active = ${rw.active},
      sort_order = ${rw.sortOrder}, image_file_id = ${rw.imageFileId}, max_per_visit = ${rw.maxPerVisit}, max_claims_per_store = ${rw.maxClaimsPerStore}, updated_at = now()
    where org_id = ${orgId} and id = ${id}`);
}

export interface RewardStoreRow {
  readonly rewardId: string;
  readonly storeId: string;
  readonly offered: boolean;
}

export async function listRewardStores(tx: Tx, orgId: string): Promise<RewardStoreRow[]> {
  return rowsOf(await tx.execute(sql`select reward_id, store_id, offered from loyalty_reward_stores where org_id = ${orgId}`)).map((r) => ({ rewardId: String(r.reward_id), storeId: String(r.store_id), offered: r.offered === true }));
}

/** Replaces a reward's per-store rows. `offered` true rows are the allow-list (when any exist only those stores offer it); false rows are opt-outs. A store with no row follows the list. */
export async function setRewardStores(tx: Tx, orgId: string, rewardId: string, rows: readonly { storeId: string; offered: boolean }[]): Promise<void> {
  await tx.execute(sql`delete from loyalty_reward_stores where org_id = ${orgId} and reward_id = ${rewardId}`);
  for (const r of rows) await tx.execute(sql`insert into loyalty_reward_stores (reward_id, store_id, org_id, offered) values (${rewardId}, ${r.storeId}, ${orgId}, ${r.offered})`);
}

/** The rule (F8): no `offered` rows = every store; any `offered` rows = only those stores; an `offered = false` row is always that store's opt-out. */
export async function rewardOfferedAt(tx: Tx, orgId: string, rewardId: string, storeId: string): Promise<boolean> {
  const [r] = rowsOf(
    await tx.execute(sql`select
        exists (select 1 from loyalty_reward_stores where org_id = ${orgId} and reward_id = ${rewardId} and store_id = ${storeId} and offered = false) as opted_out,
        exists (select 1 from loyalty_reward_stores where org_id = ${orgId} and reward_id = ${rewardId} and offered = true) as has_list,
        exists (select 1 from loyalty_reward_stores where org_id = ${orgId} and reward_id = ${rewardId} and store_id = ${storeId} and offered = true) as on_list`),
  );
  if (r!.opted_out === true) return false;
  return r!.has_list === true ? r!.on_list === true : true;
}

export interface StoreSwitchRow {
  readonly storeId: string;
  readonly enabled: boolean;
}

export async function listStoreSwitches(tx: Tx, orgId: string): Promise<StoreSwitchRow[]> {
  return rowsOf(await tx.execute(sql`select store_id, enabled from loyalty_store_switches where org_id = ${orgId}`)).map((r) => ({ storeId: String(r.store_id), enabled: r.enabled === true }));
}

/** No row = off. */
export async function storeSwitchOn(tx: Tx, orgId: string, storeId: string): Promise<boolean> {
  const [r] = rowsOf(await tx.execute(sql`select enabled from loyalty_store_switches where org_id = ${orgId} and store_id = ${storeId}`));
  return r?.enabled === true;
}

export async function setStoreSwitch(tx: Tx, orgId: string, storeId: string, enabled: boolean, by: string): Promise<void> {
  await tx.execute(sql`insert into loyalty_store_switches (store_id, org_id, enabled, updated_by) values (${storeId}, ${orgId}, ${enabled}, ${by})
    on conflict (store_id) do update set enabled = excluded.enabled, updated_by = excluded.updated_by, updated_at = now()`);
}

// ---------------------------------------------------------------------------------------------------------------------
// The ledger (append-only; the balance is the SUM)
// ---------------------------------------------------------------------------------------------------------------------
export interface LedgerRow {
  readonly id: string;
  readonly memberId: string;
  readonly kind: LoyaltyLedgerKind;
  readonly points: number;
  readonly storeId: string | null;
  readonly sessionId: string | null;
  readonly receiptId: string | null;
  readonly redemptionId: string | null;
  readonly reason: string | null;
  readonly actorPersonId: string | null;
  readonly createdAt: Date;
}

const ledgerOf = (r: Row): LedgerRow => ({
  id: String(r.id),
  memberId: String(r.member_id),
  kind: r.kind as LoyaltyLedgerKind,
  points: Number(r.points),
  storeId: sn(r.store_id),
  sessionId: sn(r.session_id),
  receiptId: sn(r.receipt_id),
  redemptionId: sn(r.redemption_id),
  reason: sn(r.reason),
  actorPersonId: sn(r.actor_person_id),
  createdAt: d(r.created_at),
});

/** The member's own history as the diner role may read it: no actor, no replay link (migration 0336). */
export async function ledgerOfMemberForDiner(tx: Tx, orgId: string, memberId: string, limit: number): Promise<LedgerRow[]> {
  return rowsOf(
    await tx.execute(sql`select id, member_id, kind, points, store_id, session_id, receipt_id, redemption_id, reason, created_at from loyalty_ledger
      where org_id = ${orgId} and member_id = ${memberId} and points <> 0 order by created_at desc, id desc limit ${limit}`),
  ).map(ledgerOf);
}

export interface NewLedgerRow {
  readonly orgId: string;
  readonly memberId: string;
  readonly kind: LoyaltyLedgerKind;
  readonly points: number;
  readonly storeId?: string | null;
  readonly sessionId?: string | null;
  readonly receiptId?: string | null;
  readonly redemptionId?: string | null;
  readonly reason?: string | null;
  /** reverse_earn only: points the take-back could not take. */
  readonly shortfall?: number;
  readonly actorPersonId?: string | null;
  /** T-734 S5: the v1 replay link of a row landed from v1, and the time v1 gave it (null = now). */
  readonly replayLinkId?: string | null;
  readonly createdAt?: Date | null;
}

export async function insertLedger(tx: Tx, o: NewLedgerRow): Promise<string> {
  const at = o.createdAt ? o.createdAt.toISOString() : null;
  const [r] = rowsOf(
    await tx.execute(sql`insert into loyalty_ledger (org_id, member_id, kind, points, store_id, session_id, receipt_id, redemption_id, reason, shortfall, actor_person_id, replay_link_id, created_at)
      values (${o.orgId}, ${o.memberId}, ${o.kind}, ${o.points}, ${o.storeId ?? null}, ${o.sessionId ?? null}, ${o.receiptId ?? null}, ${o.redemptionId ?? null}, ${o.reason ?? null}, ${o.shortfall ?? 0}, ${o.actorPersonId ?? null},
        ${o.replayLinkId ?? null}, coalesce(${at}::timestamptz, now())) returning id`),
  );
  return String(r!.id);
}

export async function balanceOf(tx: Tx, orgId: string, memberId: string): Promise<number> {
  const [r] = rowsOf(await tx.execute(sql`select coalesce(sum(points), 0) as bal from loyalty_ledger where org_id = ${orgId} and member_id = ${memberId}`));
  return Number(r!.bal);
}

/** Points held for the member right now: held codes not yet expired, plus applied codes whose bill is not yet paid. */
export async function heldOf(tx: Tx, orgId: string, memberId: string): Promise<number> {
  const [r] = rowsOf(
    await tx.execute(sql`select coalesce(sum(points_cost), 0) as held from loyalty_redemptions where org_id = ${orgId} and member_id = ${memberId}
      and ((status = 'held' and expires_at > now()) or (status = 'applied' and spent_at is null))`),
  );
  return Number(r!.held);
}

export async function ledgerOfMember(tx: Tx, orgId: string, memberId: string, limit: number): Promise<LedgerRow[]> {
  return rowsOf(await tx.execute(sql`select * from loyalty_ledger where org_id = ${orgId} and member_id = ${memberId} order by created_at desc, id desc limit ${limit}`)).map(ledgerOf);
}

/** Sum of the signed points of one kind posted for a receipt (earn is positive, reverse_earn negative). */
export async function sumForReceipt(tx: Tx, orgId: string, receiptId: string, kind: LoyaltyLedgerKind): Promise<number> {
  const [r] = rowsOf(await tx.execute(sql`select coalesce(sum(points), 0) as s from loyalty_ledger where org_id = ${orgId} and receipt_id = ${receiptId} and kind = ${kind}`));
  return Number(r!.s);
}

/** Points taken back for a receipt so far PLUS the shortfall already recorded: what a refund must never be asked to take again. */
export async function takenBackForReceipt(tx: Tx, orgId: string, receiptId: string): Promise<number> {
  const [r] = rowsOf(await tx.execute(sql`select coalesce(sum(-points + shortfall), 0) as s from loyalty_ledger where org_id = ${orgId} and receipt_id = ${receiptId} and kind = 'reverse_earn'`));
  return Number(r!.s);
}

export async function earnRowForReceipt(tx: Tx, orgId: string, receiptId: string): Promise<LedgerRow | undefined> {
  const [r] = rowsOf(await tx.execute(sql`select * from loyalty_ledger where org_id = ${orgId} and receipt_id = ${receiptId} and kind = 'earn' limit 1`));
  return r ? ledgerOf(r) : undefined;
}

// ---------------------------------------------------------------------------------------------------------------------
// Redemption codes
// ---------------------------------------------------------------------------------------------------------------------
export interface RedemptionRow {
  readonly id: string;
  readonly orgId: string;
  readonly memberId: string;
  readonly rewardId: string;
  readonly rewardName: string;
  readonly pointsCost: number;
  readonly rewardKind: LoyaltyRewardKind;
  readonly rewardValue: string;
  readonly storeId: string;
  readonly sessionId: string;
  readonly status: LoyaltyRedemptionStatus;
  readonly expiresAt: Date;
  /** held and past `expires_at` (the database clock). */
  readonly expired: boolean;
  readonly appliedAt: Date | null;
  readonly spentAt: Date | null;
  readonly receiptId: string | null;
  readonly discountCentavos: number | null;
  readonly createdAt: Date;
}

const redemptionOf = (r: Row): RedemptionRow => ({
  id: String(r.id),
  orgId: String(r.org_id),
  memberId: String(r.member_id),
  rewardId: String(r.reward_id),
  rewardName: String(r.reward_name),
  pointsCost: Number(r.points_cost),
  rewardKind: r.reward_kind as LoyaltyRewardKind,
  rewardValue: String(r.reward_value),
  storeId: String(r.store_id),
  sessionId: String(r.session_id),
  status: r.status as LoyaltyRedemptionStatus,
  expiresAt: d(r.expires_at),
  expired: r.expired === true,
  appliedAt: dn(r.applied_at),
  spentAt: dn(r.spent_at),
  receiptId: sn(r.receipt_id),
  discountCentavos: r.discount_centavos == null ? null : Number(r.discount_centavos),
  createdAt: d(r.created_at),
});

const REDEMPTION_COLS = sql`id, org_id, member_id, reward_id, reward_name, points_cost, reward_kind, reward_value, store_id, session_id, status, expires_at,
  (status = 'held' and now() > expires_at) as expired, applied_at, spent_at, receipt_id, discount_centavos, created_at`;

/** Tries to insert a held code; false when the 6 characters collide with another HELD code of the org (the caller draws another). */
export async function insertRedemption(
  tx: Tx,
  o: { orgId: string; memberId: string; reward: RewardRow; code: string; storeId: string; sessionId: string; minutes: number },
): Promise<string | null> {
  const rows = rowsOf(
    await tx.execute(sql`insert into loyalty_redemptions (org_id, member_id, reward_id, reward_name, points_cost, reward_kind, reward_value, code, store_id, session_id, status, expires_at)
      values (${o.orgId}, ${o.memberId}, ${o.reward.id}, ${o.reward.name}, ${o.reward.pointsCost}, ${o.reward.kind}, ${o.reward.value}, ${o.code}, ${o.storeId}, ${o.sessionId}, 'held', now() + make_interval(mins => ${o.minutes}))
      on conflict (org_id, code) where status = 'held' do nothing returning id`),
  );
  return rows[0] ? String(rows[0].id) : null;
}

/** The HELD code with this text, locked; the latest non-held row with the text when there is no held one (so a spent or cancelled code can be named in plain words). */
export async function findByCodeForUpdate(tx: Tx, orgId: string, code: string): Promise<RedemptionRow | undefined> {
  const [held] = rowsOf(await tx.execute(sql`select ${REDEMPTION_COLS} from loyalty_redemptions where org_id = ${orgId} and code = ${code} and status = 'held' for update`));
  if (held) return redemptionOf(held);
  const [other] = rowsOf(await tx.execute(sql`select ${REDEMPTION_COLS} from loyalty_redemptions where org_id = ${orgId} and code = ${code} order by created_at desc limit 1 for update`));
  return other ? redemptionOf(other) : undefined;
}

export async function getRedemption(tx: Tx, orgId: string, id: string, lock = false): Promise<RedemptionRow | undefined> {
  const [r] = rowsOf(await tx.execute(sql`select ${REDEMPTION_COLS} from loyalty_redemptions where org_id = ${orgId} and id = ${id} ${lock ? sql`for update` : sql``}`));
  return r ? redemptionOf(r) : undefined;
}

/** Live codes of a member (held and not expired, or applied and unpaid), newest first. The code text itself is returned only to the member (S3), never listed by staff screens. */
export async function liveOfMember(tx: Tx, orgId: string, memberId: string): Promise<RedemptionRow[]> {
  return rowsOf(
    await tx.execute(sql`select ${REDEMPTION_COLS} from loyalty_redemptions where org_id = ${orgId} and member_id = ${memberId}
      and ((status = 'held' and expires_at > now()) or (status = 'applied' and spent_at is null)) order by created_at desc`),
  ).map(redemptionOf);
}

export async function codeOfRedemption(tx: Tx, orgId: string, id: string): Promise<string | null> {
  const [r] = rowsOf(await tx.execute(sql`select code from loyalty_redemptions where org_id = ${orgId} and id = ${id}`));
  return r ? String(r.code) : null;
}

/** Applied (not yet released) or live-held codes of one reward by one member on one table session: the per-visit count. */
export async function countForVisit(tx: Tx, orgId: string, memberId: string, rewardId: string, sessionId: string): Promise<number> {
  const [r] = rowsOf(
    await tx.execute(sql`select count(*) as n from loyalty_redemptions where org_id = ${orgId} and member_id = ${memberId} and reward_id = ${rewardId} and session_id = ${sessionId}
      and ((status = 'held' and expires_at > now()) or status = 'applied')`),
  );
  return Number(r!.n);
}

/** Applied (paid or not) plus live-held codes of one reward at one store: the per-store cap count. */
export async function countForStore(tx: Tx, orgId: string, rewardId: string, storeId: string): Promise<number> {
  const [r] = rowsOf(
    await tx.execute(sql`select count(*) as n from loyalty_reward_claims where org_id = ${orgId} and reward_id = ${rewardId} and store_id = ${storeId}
      and ((status = 'held' and expires_at > now()) or status = 'applied')`),
  );
  return Number(r!.n);
}

/** held -> applied (the cashier put it on the bill). Guarded by status so a lost race changes nothing. */
export async function markApplied(tx: Tx, orgId: string, id: string, by: string, discountCentavos: number): Promise<boolean> {
  const rows = rowsOf(
    await tx.execute(sql`update loyalty_redemptions set status = 'applied', applied_at = now(), applied_by = ${by}, discount_centavos = ${discountCentavos}
      where org_id = ${orgId} and id = ${id} and status = 'held' and expires_at > now() returning id`),
  );
  return rows.length === 1;
}

/** applied -> paid: the points are spent. */
export async function markSpent(tx: Tx, orgId: string, id: string, receiptId: string): Promise<boolean> {
  const rows = rowsOf(
    await tx.execute(sql`update loyalty_redemptions set spent_at = now(), receipt_id = ${receiptId} where org_id = ${orgId} and id = ${id} and status = 'applied' and spent_at is null returning id`),
  );
  return rows.length === 1;
}

/** held -> cancelled (the member or the cashier cancelled the code). */
export async function markCancelled(tx: Tx, orgId: string, id: string): Promise<boolean> {
  const rows = rowsOf(await tx.execute(sql`update loyalty_redemptions set status = 'cancelled', ended_at = now() where org_id = ${orgId} and id = ${id} and status = 'held' returning id`));
  return rows.length === 1;
}

/** applied -> released (an unpaid bill was voided or the line removed, or a paid bill was fully refunded). */
export async function markReleased(tx: Tx, orgId: string, id: string): Promise<boolean> {
  const rows = rowsOf(await tx.execute(sql`update loyalty_redemptions set status = 'released', ended_at = now() where org_id = ${orgId} and id = ${id} and status = 'applied' returning id`));
  return rows.length === 1;
}

/** Applied codes on a table session (to release them when it is voided). */
export async function appliedOfSession(tx: Tx, orgId: string, sessionId: string, lock = false): Promise<RedemptionRow[]> {
  return rowsOf(await tx.execute(sql`select ${REDEMPTION_COLS} from loyalty_redemptions where org_id = ${orgId} and session_id = ${sessionId} and status = 'applied' order by created_at ${lock ? sql`for update` : sql``}`)).map(redemptionOf);
}

/** Held codes (not yet on the bill) of a table session, to cancel them when it is voided. */
export async function heldOfSession(tx: Tx, orgId: string, sessionId: string, lock = false): Promise<RedemptionRow[]> {
  return rowsOf(await tx.execute(sql`select ${REDEMPTION_COLS} from loyalty_redemptions where org_id = ${orgId} and session_id = ${sessionId} and status = 'held' order by created_at ${lock ? sql`for update` : sql``}`)).map(redemptionOf);
}

/** Applied-and-paid codes of one receipt (to return their points on a refund). */
export async function spentOfReceipt(tx: Tx, orgId: string, receiptId: string): Promise<RedemptionRow[]> {
  return rowsOf(await tx.execute(sql`select ${REDEMPTION_COLS} from loyalty_redemptions where org_id = ${orgId} and receipt_id = ${receiptId} and status = 'applied' and spent_at is not null`)).map(redemptionOf);
}

/** T-734 S4: every code that was spent on a receipt, whatever became of it since (a full refund releases it), for the receipt's reward line. */
export async function redemptionsOfReceipt(tx: Tx, orgId: string, receiptId: string): Promise<RedemptionRow[]> {
  return rowsOf(await tx.execute(sql`select ${REDEMPTION_COLS} from loyalty_redemptions where org_id = ${orgId} and receipt_id = ${receiptId} and spent_at is not null order by applied_at`)).map(redemptionOf);
}

/** T-734 S4: the member's balance as it stood right after this receipt's own earn / redeem rows (so a reprint never shows today's balance). null when the receipt has no such row. */
export async function balanceAfterReceipt(tx: Tx, orgId: string, memberId: string, receiptId: string): Promise<number | null> {
  const [r] = rowsOf(
    await tx.execute(sql`select (select coalesce(sum(points), 0) from loyalty_ledger where org_id = ${orgId} and member_id = ${memberId}
        and created_at <= (select max(created_at) from loyalty_ledger where org_id = ${orgId} and receipt_id = ${receiptId} and kind in ('earn', 'redeem'))) as bal,
      exists (select 1 from loyalty_ledger where org_id = ${orgId} and receipt_id = ${receiptId} and kind in ('earn', 'redeem')) as has_rows`),
  );
  return r && r.has_rows === true ? Number(r.bal) : null;
}

/** Held codes of a member that are still live (the delete job skips such a member; "Delete member" cancels them). */
export async function cancelLiveOfMember(tx: Tx, orgId: string, memberId: string): Promise<number> {
  const rows = rowsOf(await tx.execute(sql`update loyalty_redemptions set status = 'cancelled', ended_at = now() where org_id = ${orgId} and member_id = ${memberId} and status = 'held' returning id`));
  return rows.length;
}

// ---------------------------------------------------------------------------------------------------------------------
// The card linked to a bill
// ---------------------------------------------------------------------------------------------------------------------
export interface LinkRow {
  readonly id: string;
  readonly memberId: string;
  readonly storeId: string;
  readonly sessionId: string;
  readonly linkedBy: LoyaltyLinkBy;
  readonly linkedAt: Date;
}

const linkOf = (r: Row): LinkRow => ({ id: String(r.id), memberId: String(r.member_id), storeId: String(r.store_id), sessionId: String(r.session_id), linkedBy: r.link_source as LoyaltyLinkBy, linkedAt: d(r.linked_at) });

export async function getLinkOfSession(tx: Tx, orgId: string, sessionId: string, lock = false): Promise<LinkRow | undefined> {
  const [r] = rowsOf(await tx.execute(sql`select id, member_id, store_id, session_id, link_source, linked_at from loyalty_session_links where org_id = ${orgId} and session_id = ${sessionId} ${lock ? sql`for update` : sql``}`));
  return r ? linkOf(r) : undefined;
}

/** One member per session: false when the session already has a card. */
export async function insertLink(tx: Tx, o: { orgId: string; storeId: string; sessionId: string; memberId: string; linkedBy: LoyaltyLinkBy; linkedByPerson: string | null }): Promise<boolean> {
  const rows = rowsOf(
    await tx.execute(sql`insert into loyalty_session_links (org_id, store_id, session_id, member_id, link_source, linked_by_person) values (${o.orgId}, ${o.storeId}, ${o.sessionId}, ${o.memberId}, ${o.linkedBy}, ${o.linkedByPerson})
      on conflict (session_id) do nothing returning id`),
  );
  return rows.length === 1;
}

export async function deleteLink(tx: Tx, orgId: string, sessionId: string): Promise<void> {
  await tx.execute(sql`delete from loyalty_session_links where org_id = ${orgId} and session_id = ${sessionId}`);
}

export async function deleteLinksOfMember(tx: Tx, orgId: string, memberId: string): Promise<void> {
  await tx.execute(sql`delete from loyalty_session_links where org_id = ${orgId} and member_id = ${memberId}`);
}

/** The table session the caller names exists, is open, and belongs to this store (a fact about the bill, read for the card and the code). */
export async function openSessionOfStore(tx: Tx, orgId: string, storeId: string, sessionId: string): Promise<boolean> {
  const rows = rowsOf(await tx.execute(sql`select 1 from table_sessions where org_id = ${orgId} and store_id = ${storeId} and id = ${sessionId} and status = 'open' limit 1`));
  return rows.length > 0;
}

export async function storeName(tx: Tx, orgId: string, storeId: string): Promise<string | null> {
  const [r] = rowsOf(await tx.execute(sql`select name from stores where org_id = ${orgId} and id = ${storeId}`));
  return r ? String(r.name) : null;
}
