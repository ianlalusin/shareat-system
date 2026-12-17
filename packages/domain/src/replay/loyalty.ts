/**
 * T-734 S5 - the loyalty replay kinds. docs/tasks/734-loyalty-c8.md "S5 - Replay kinds", "S0 answers", "Ian's ruling, 16 Dec 2026" (ONE shared balance in v2 during the store-by-store switch).
 *
 *   order 1 loyalty_reward      loyaltyRewards/*                          -> loyalty_rewards (+ per-store rows)
 *   order 2 loyalty_member      customers/{phone}, legacyLoyaltyCustomers -> person + phone identity + loyalty_members (+ the v1 bcrypt hash) + one v1_opening row
 *   order 3 loyalty_ledger      customers/{phone}/pointsLedger/*          -> loyalty_ledger (earn / reverse_earn / redeem / return_redeem / transfer_*), then SETTLE: v1_sync rows
 *   order 4 loyalty_redemption  loyaltyRedemptions/*                      -> loyalty_redemptions
 *   order 5 loyalty_log         loyaltyLogs*                              -> one audit row each (the R4 archive does not exist yet; 90 days only for login failures)
 *
 * ## What is different from the store kinds
 *  - ORG-WIDE (`scope: 'org'`): loyalty belongs to the organisation, so a store's "Last day on v1" does not cut it, the date range on the command does not filter it, and its links carry no store and
 *    no business date. The match is one row per kind.
 *  - `mutable` (ruling 13): a member's, reward's and code's v1 document changes all the time. A landed record whose document changed is UPDATED (a profile, a reward, a code's status); the balance is
 *    never "changed in v1": it is the ledger's job, and what the ledger cannot explain becomes one correcting `v1_sync` row (amber on the match).
 *  - POINTS, not pesos (`unit: 'points'`): compared as whole numbers.
 *  - PRIVACY (ruling 15): `v1_path` is `customers/h:<keyed hash of the phone>`, never the phone; the phone travels in `doc.subject`, in memory only. Nothing here logs a phone, a code or a name.
 *  - The v1 reader is INJECTED (`ctx.loyaltyReader`). Absent, the kinds say so in one sentence and nothing runs.
 *
 * ## Wipe is SOFT, and refused once v2 has loyalty records of its own (ruling 14)
 * The ledger is append-only by trigger and the app role has no DELETE on members, rewards or redemptions (migration 0333), so a wipe cannot delete: it appends a correcting row for each ledger row it
 * made, anonymises the member (the S1 delete: phone and profile erased, the shell kept so the ledger still resolves), withdraws the reward and cancels or releases the code. A re-replay then makes
 * fresh members and rows (a withdrawn reward is reused). Any ledger row, code or linked card v2 wrote itself blocks the wipe: it would destroy real earnings.
 */
import type { Actor } from '@shareat/auth';
import { auditLogRepo, loyaltyRepo, loyaltyReplayRepo, personsRepo, posV1Repo, v1ReplayRepo, type Tx } from '@shareat/db';
import { money, type Money } from '@shareat/core/money';
import { decimal } from '@shareat/core/money';
import { normalizePhone, pesosToCentavos } from '../loyalty/codes';
import { loyaltyKeyHash } from '../loyalty/members';
import { refuse } from '../shared/refusal';
import {
  derivedUuid,
  heldPoints,
  lastSegment,
  legacyPhoneId,
  INT4_MAX,
  LOG_FAILURE_KEEP_DAYS,
  parseLedgerEntry,
  parseLog,
  parseMember,
  parseRedemption,
  parseReward,
  type V1Reward,
} from './loyalty-v1';
import type { LoyaltyV1Reader, OrgReplayKind, V1Doc, WipeBlocked } from './types';

const NO_READER = 'The v1 loyalty reader is not connected (V1_POS_FIRESTORE_KEY_PATH is not set, or its file is missing), so no loyalty record can be read. Nothing was changed.';
const WITHDRAWN = 'Withdrawn by the v1 replay wipe';

const needReader = (ctx: { loyaltyReader?: LoyaltyV1Reader }): LoyaltyV1Reader => {
  if (!ctx.loyaltyReader) throw refuse('loyalty replay: no v1 reader connected', NO_READER);
  return ctx.loyaltyReader;
};

/** `h:<keyed hash>`: what a link stores in place of a phone or a v1 id that carries one. */
const hashed = (orgId: string, value: string): string => `h:${loyaltyKeyHash(orgId, `v1:${value}`)}`;

const pointsMoney = (n: number): Money => money(`${n}.00`);

/** v1 store id (the old ERP's or the old POS's) -> the v2 store, from the live store links. */
async function storeMap(tx: Tx, orgId: string): Promise<Map<string, string>> {
  const m = new Map<string, string>();
  for (const l of await posV1Repo.listLiveLinks(tx, orgId)) {
    m.set(l.posStoreId, l.storeId);
    if (l.v1ErpStoreId) m.set(l.v1ErpStoreId, l.storeId);
  }
  return m;
}

const refusedOf = (refused: string): { refused: string } => ({ refused });

/** Ruling 14: asked once, before a wipe starts. */
async function nativeGuard(tx: Tx, orgId: string): Promise<string | null> {
  const n = await loyaltyReplayRepo.nativeRowCounts(tx, orgId);
  if (n.ledger + n.redemptions + n.links === 0) return null;
  return 'v2 now holds loyalty records of its own (points earned or spent, a code or a card linked to a bill), so loyalty is no longer wiped: that would destroy real earnings. Nothing was removed.';
}

// ---------------------------------------------------------------------------------------------------------------------
// 1. Rewards
// ---------------------------------------------------------------------------------------------------------------------
async function writeReward(tx: Tx, actor: Actor, r: V1Reward, existingId: string | null): Promise<{ id: string } | { refused: string }> {
  const stores = await storeMap(tx, actor.orgId);
  const wanted = [...new Set([...r.applicableStoreIds, ...r.disabledStoreIds])];
  const unmapped = wanted.find((id) => !stores.has(id));
  if (unmapped !== undefined) return refusedOf('a store this reward names is not linked to a v2 store ("store not linked"); link it under Settings > Old POS link');
  const input: loyaltyRepo.RewardInput = {
    name: r.name,
    description: r.description,
    pointsCost: r.pointsCost,
    kind: r.kind,
    value: decimal(r.value, '12,2'),
    active: r.active,
    sortOrder: r.sortOrder,
    imageFileId: null,
    maxPerVisit: r.maxPerVisit,
    maxClaimsPerStore: r.maxClaimsPerStore,
  };
  let id = existingId;
  if (!id) id = await loyaltyReplayRepo.findWithdrawnReward(tx, actor.orgId, actor.personId, r.name, r.pointsCost, r.kind);
  if (id) await loyaltyRepo.updateReward(tx, actor.orgId, id, input);
  else id = await loyaltyRepo.insertReward(tx, actor.orgId, actor.personId, input);
  const out = new Set(r.disabledStoreIds.map((s) => stores.get(s)!));
  const only = [...new Set(r.applicableStoreIds.map((s) => stores.get(s)!))].filter((s) => !out.has(s));
  // v1 "applicable" empty = every store. An allow-list whose every store also opted out leaves nobody: only the opt-outs remain, which is what v1 shows (offered nowhere).
  await loyaltyRepo.setRewardStores(tx, actor.orgId, id, [...only.map((storeId) => ({ storeId, offered: true })), ...[...out].map((storeId) => ({ storeId, offered: false }))]);
  return { id };
}

export const loyaltyRewardKind: OrgReplayKind = {
  kind: 'loyalty_reward',
  label: 'Loyalty rewards',
  order: 1,
  scope: 'org',
  unit: 'points',
  mutable: true,
  wipeGuard: nativeGuard,
  async listOrg(ctx) {
    return (await needReader(ctx).rewards()).map((d) => ({ path: `loyaltyRewards/${lastSegment(d.path)}`, data: d.data }));
  },
  v1Amount(doc) {
    const p = parseReward(doc.data);
    return p.ok ? pointsMoney(p.value.pointsCost) : null;
  },
  async land(tx, actor, doc) {
    const p = parseReward(doc.data);
    if (!p.ok) return refusedOf(p.reason);
    const w = await writeReward(tx, actor, p.value, null);
    return 'refused' in w ? w : { v2Table: 'loyalty_rewards', v2Id: w.id };
  },
  async update(tx, actor, doc, link) {
    const p = parseReward(doc.data);
    if (!p.ok) return refusedOf(p.reason);
    if (!link.v2Id) return refusedOf('the link names no reward');
    const w = await writeReward(tx, actor, p.value, link.v2Id);
    return 'refused' in w ? w : 'updated';
  },
  v2Org: async (tx, orgId) => {
    const t = await loyaltyReplayRepo.replayLoyaltyTotals(tx, orgId, 'loyalty_reward');
    return { count: t.count, amount: t.points, synced: 0 };
  },
  async wipe(tx, actor, link) {
    if (link.v2Table !== 'loyalty_rewards' || !link.v2Id) return { blocked: 'the link does not name a reward' };
    const reward = await loyaltyRepo.getReward(tx, actor.orgId, link.v2Id);
    if (!reward) return 'wiped';
    const by = await loyaltyReplayRepo.rewardMaker(tx, actor.orgId, link.v2Id);
    if (by !== actor.personId) return { blocked: 'that reward was not made by the replay, so it is left alone' };
    await loyaltyRepo.updateReward(tx, actor.orgId, reward.id, { ...reward, active: false });
    await loyaltyRepo.setRewardStores(tx, actor.orgId, reward.id, []);
    return 'wiped';
  },
};

// ---------------------------------------------------------------------------------------------------------------------
// 2. Members (and the parked legacy records)
// ---------------------------------------------------------------------------------------------------------------------
const LEGACY = 'legacyLoyaltyCustomers';

/** v1 points the member's own ledger explains (every entry the replay can read, signed as v2 stores it). */
async function explainedByLedger(reader: LoyaltyV1Reader, phoneId: string): Promise<number> {
  let sum = 0;
  for (const e of await reader.ledgerOf(phoneId)) {
    const p = parseLedgerEntry(e.data);
    if (p.ok) sum += p.value.points;
  }
  return sum;
}

export const loyaltyMemberKind: OrgReplayKind = {
  kind: 'loyalty_member',
  label: 'Loyalty members',
  order: 2,
  scope: 'org',
  unit: 'points',
  mutable: true,
  wipeGuard: nativeGuard,
  async listOrg(ctx, orgId) {
    const reader = needReader(ctx);
    const live: V1Doc[] = [];
    for (const d of await reader.members()) {
      const id = lastSegment(d.path);
      // The bcrypt hash lives in customers/{phone}/secrets/auth; older members may still carry it on the customer doc. The secret wins.
      const secret = await reader.secretOf(id);
      const fromSecret = typeof secret?.data['passwordHash'] === 'string' ? secret.data['passwordHash'] : null;
      live.push({ path: `customers/${hashed(orgId, id)}`, data: fromSecret ? { ...d.data, passwordHash: fromSecret } : d.data, subject: id });
    }
    const parked = (await reader.legacyMembers()).map((d): V1Doc => ({ path: `${LEGACY}/${hashed(orgId, lastSegment(d.path))}`, data: d.data, subject: legacyPhoneId(lastSegment(d.path), d.data) }));
    return [...live, ...parked];
  },
  v1Amount(doc) {
    const p = parseMember(doc.subject ?? '', doc.data, doc.path.startsWith(`${LEGACY}/`));
    return p.ok ? pointsMoney(p.value.balance) : null;
  },
  async land(tx, actor, doc, ctx, meta) {
    const legacy = doc.path.startsWith(`${LEGACY}/`);
    const p = parseMember(doc.subject ?? '', doc.data, legacy);
    if (!p.ok) return refusedOf(p.reason);
    const m = p.value;
    await loyaltyRepo.lockPhone(tx, actor.orgId, m.phone);
    if (await loyaltyRepo.findMemberByPhone(tx, actor.orgId, m.phone)) {
      return refusedOf('v2 already has a member on this phone that the replay did not make; it is left alone');
    }
    if (await loyaltyReplayRepo.phoneIdentityTaken(tx, m.phone)) return refusedOf('another person in v2 already holds this phone number');
    const person = await personsRepo.insertPerson(tx, { orgId: actor.orgId, displayName: m.name });
    await loyaltyReplayRepo.addPhoneIdentity(tx, person.id, m.phone);
    const memberId = await loyaltyReplayRepo.insertReplayMember(tx, {
      orgId: actor.orgId, personId: person.id, name: m.name, email: m.email, address: m.address, birthday: m.birthday, source: legacy ? 'v1_legacy_unclaimed' : 'v1_replay',
    });
    if (m.bcryptHash) await loyaltyReplayRepo.saveReplayBcrypt(tx, { orgId: actor.orgId, memberId, bcryptHash: m.bcryptHash });
    // What v1's own ledger entries do not explain is the opening; the entries themselves land with loyalty_ledger, so the balance is not counted twice.
    const explained = legacy ? 0 : await explainedByLedger(needReader(ctx), doc.subject ?? '');
    const opening = m.balance - explained;
    if (opening > INT4_MAX) return refusedOf('the opening balance is too large for v2 to hold');
    if (opening > 0) {
      await loyaltyRepo.insertLedger(tx, { orgId: actor.orgId, memberId, kind: 'v1_opening', points: opening, reason: 'v1 balance that the v1 ledger entries do not explain', actorPersonId: actor.personId, replayLinkId: meta.linkId });
    }
    return { v2Table: 'loyalty_members', v2Id: memberId };
  },
  async update(tx, actor, doc, link) {
    const legacy = doc.path.startsWith(`${LEGACY}/`);
    const p = parseMember(doc.subject ?? '', doc.data, legacy);
    if (!p.ok) return refusedOf(p.reason);
    if (!link.v2Id) return refusedOf('the link names no member');
    const member = await loyaltyRepo.getMember(tx, actor.orgId, link.v2Id, true);
    if (!member || member.status !== 'active') return refusedOf('the v2 member was deleted, so the v1 change is not applied');
    const m = p.value;
    // A member who has signed up or accepted the notice in v2 owns their profile now: the update then changes nothing (the call returns false), and that is not an error.
    await loyaltyReplayRepo.updateReplayMember(tx, { orgId: actor.orgId, memberId: member.id, name: m.name, email: m.email, address: m.address, birthday: m.birthday });
    if (m.bcryptHash) await loyaltyReplayRepo.saveReplayBcrypt(tx, { orgId: actor.orgId, memberId: member.id, bcryptHash: m.bcryptHash });
    return 'updated';
  },
  v2Org: async (tx, orgId) => {
    const t = await loyaltyReplayRepo.replayLoyaltyTotals(tx, orgId, 'loyalty_member');
    return { count: t.count, amount: t.points, synced: t.synced };
  },
  async wipe(tx, actor, link) {
    if (link.v2Table !== 'loyalty_members' || !link.v2Id) return { blocked: 'the link does not name a member' };
    const member = await loyaltyRepo.getMember(tx, actor.orgId, link.v2Id, true);
    if (!member || member.status === 'deleted') return 'wiped';
    if (member.source !== 'v1_replay' && member.source !== 'v1_legacy_unclaimed') return { blocked: 'that member was not made by the replay, so it is left alone' };
    const login = await loyaltyRepo.getLogin(tx, actor.orgId, member.id);
    if (member.consentedAt !== null || login?.passwordHash) return { blocked: 'that member has signed in on v2 and chosen their own password, so it is left alone' };
    if (await loyaltyReplayRepo.personHoldsRole(tx, actor.orgId, member.personId)) return { blocked: 'that person also holds a role in v2, so it is left alone' };
    await loyaltyRepo.cancelLiveOfMember(tx, actor.orgId, member.id);
    await loyaltyRepo.deleteLinksOfMember(tx, actor.orgId, member.id);
    await loyaltyRepo.deleteLogin(tx, actor.orgId, member.id);
    await loyaltyRepo.anonymiseMember(tx, actor.orgId, member.id, member.personId);
    return 'wiped';
  },
};

// ---------------------------------------------------------------------------------------------------------------------
// 3. The points ledger
// ---------------------------------------------------------------------------------------------------------------------
export const loyaltyLedgerKind: OrgReplayKind = {
  kind: 'loyalty_ledger',
  label: 'Loyalty points history',
  order: 3,
  scope: 'org',
  unit: 'points',
  // A v1 ledger entry is written once and never edited; if one is, the change is a correcting v1_sync row from the settle step, not a re-land.
  mutable: false,
  wipeGuard: nativeGuard,
  async listOrg(ctx, orgId) {
    const reader = needReader(ctx);
    const out: V1Doc[] = [];
    for (const m of await reader.members()) {
      const phoneId = lastSegment(m.path);
      const h = hashed(orgId, phoneId);
      for (const e of await reader.ledgerOf(phoneId)) out.push({ path: `customers/${h}/pointsLedger/${lastSegment(e.path)}`, data: e.data, subject: phoneId });
    }
    return out;
  },
  v1Amount(doc) {
    const p = parseLedgerEntry(doc.data);
    return p.ok ? pointsMoney(p.value.points) : null;
  },
  async land(tx, actor, doc, _ctx, meta) {
    const p = parseLedgerEntry(doc.data);
    if (!p.ok) return refusedOf(p.reason);
    const e = p.value;
    const phone = normalizePhone(doc.subject ?? '');
    const member = phone ? await loyaltyRepo.findMemberByPhone(tx, actor.orgId, phone, true) : undefined;
    if (!member) return refusedOf('this member is not in v2 yet (replay the loyalty members first)');
    // The member on this phone must be the one the replay landed from THIS v1 customer: a native v2 member (or a parked record) that the member step refused is not v1's customer (audit C3).
    const memberLink = await v1ReplayRepo.getLink(tx, actor.orgId, 'loyalty_member', `customers/${hashed(actor.orgId, doc.subject ?? '')}`);
    if (!memberLink || memberLink.state !== 'landed' || memberLink.v2Id !== member.id) return refusedOf('the v2 member on this phone was not landed from this v1 customer (replay the loyalty members first); its history is left out');
    let receiptId = e.receiptId ? derivedUuid('receipt', e.receiptId) : null;
    if (e.kind === 'earn' && receiptId) {
      // One earn per receipt (a unique index). A v2 earn for it is v2's own: refused. The replay's own earn from before a wipe is still on the (append-only) ledger, compensated: this row then carries no receipt.
      const holder = await loyaltyReplayRepo.earnHolderOfReceipt(tx, actor.orgId, receiptId);
      if (holder === 'native') return refusedOf('v2 already holds an earn of its own for this receipt');
      if (holder === 'replay') receiptId = null;
    }
    const stores = e.storeId ? await storeMap(tx, actor.orgId) : null;
    const id = await loyaltyRepo.insertLedger(tx, {
      orgId: actor.orgId,
      memberId: member.id,
      kind: e.kind,
      points: e.points,
      shortfall: e.shortfall,
      storeId: e.storeId && stores ? (stores.get(e.storeId) ?? null) : null,
      sessionId: e.sessionId ? derivedUuid('session', e.sessionId) : null,
      receiptId,
      reason: e.shortfall > 0 ? `v1 entry; short by ${e.shortfall} points` : 'v1 entry',
      actorPersonId: actor.personId,
      replayLinkId: meta.linkId,
      createdAt: e.atMs === null ? null : new Date(e.atMs),
    });
    return { v2Table: 'loyalty_ledger', v2Id: id };
  },
  /**
   * After every ledger entry: v2's balance must equal v1's `pointsBalance` for every replayed member. What the entries do not explain (an incomplete v1 ledger, a refused entry, a balance v1 moved
   * without an entry) becomes ONE `v1_sync` row of exactly the difference - amber on the match, never silent. The difference is read against the member's CURRENT v1 balance each run.
   */
  async settle(run) {
    const reader = needReader(run.ctx);
    let settled = 0;
    const notes: string[] = [];
    for (const doc of await reader.members()) {
      const phoneId = lastSegment(doc.path);
      const parsed = parseMember(phoneId, doc.data, false);
      if (!parsed.ok) continue;
      const path = `customers/${hashed(run.orgId, phoneId)}`;
      await run.inTx(async (tx) => {
        const link = await v1ReplayRepo.getLink(tx, run.orgId, 'loyalty_member', path);
        if (!link || link.state !== 'landed' || !link.v2Id) return;
        const member = await loyaltyRepo.getMember(tx, run.orgId, link.v2Id, true);
        if (!member || member.status !== 'active') return;
        // Against what the REPLAY wrote only: v2's own earns and spends are never offset (audit C2).
        const diff = parsed.value.balance - (await loyaltyReplayRepo.replayBalanceOf(tx, run.orgId, member.id));
        if (diff === 0) return;
        await loyaltyRepo.insertLedger(tx, {
          orgId: run.orgId, memberId: member.id, kind: 'v1_sync', points: diff, reason: `v1 ledger does not explain ${diff > 0 ? '+' : ''}${diff} points`, actorPersonId: run.actor.personId, replayLinkId: link.id,
        });
        settled += 1;
      });
    }
    if (settled > 0) notes.push(`${settled} member(s) needed a v1_sync correcting row`);
    return { settled, notes };
  },
  v2Org: async (tx, orgId) => {
    const t = await loyaltyReplayRepo.replayLoyaltyTotals(tx, orgId, 'loyalty_ledger');
    return { count: t.count, amount: t.points, synced: 0 };
  },
  async wipe(tx, actor, link) {
    if (link.v2Table !== 'loyalty_ledger' || !link.v2Id) return { blocked: 'the link does not name a ledger row' };
    const row = await loyaltyReplayRepo.getLedgerRow(tx, actor.orgId, link.v2Id);
    if (!row) return 'wiped';
    const member = await loyaltyRepo.getMember(tx, actor.orgId, row.memberId);
    // The ledger cannot be deleted: a live member gets one opposite row; a deleted member's rows are simply no longer anyone's balance.
    if (member && member.status === 'active' && row.points !== 0) {
      await loyaltyRepo.insertLedger(tx, { orgId: actor.orgId, memberId: row.memberId, kind: 'adjust', points: -row.points, reason: WITHDRAWN, actorPersonId: actor.personId, replayLinkId: link.id });
    }
    return 'wiped';
  },
};

// ---------------------------------------------------------------------------------------------------------------------
// 4. Redemption codes
// ---------------------------------------------------------------------------------------------------------------------
export const loyaltyRedemptionKind: OrgReplayKind = {
  kind: 'loyalty_redemption',
  label: 'Loyalty codes',
  order: 4,
  scope: 'org',
  unit: 'points',
  mutable: true,
  wipeGuard: nativeGuard,
  async listOrg(ctx) {
    return (await needReader(ctx).redemptions()).map((d) => ({ path: `loyaltyRedemptions/${lastSegment(d.path)}`, data: d.data }));
  },
  /** The points the code holds right now by v1's own rule (v1 `pointsReserved`). */
  v1Amount(doc) {
    const p = parseRedemption(lastSegment(doc.path), doc.data, new Date());
    return p.ok ? pointsMoney(heldPoints(p.value)) : null;
  },
  async land(tx, actor, doc) {
    const r = await redemptionFields(tx, actor, doc);
    if ('refused' in r) return r;
    if (r.status === 'held' && (await loyaltyReplayRepo.heldCodeExists(tx, actor.orgId, r.code))) return refusedOf('v2 already holds a live code with these 6 characters');
    const id = await loyaltyReplayRepo.insertReplayRedemption(tx, r);
    return { v2Table: 'loyalty_redemptions', v2Id: id };
  },
  async update(tx, actor, doc, link) {
    if (!link.v2Id) return refusedOf('the link names no code');
    const r = await redemptionFields(tx, actor, doc);
    if ('refused' in r) return r;
    if (r.status === 'held' && (await loyaltyReplayRepo.heldCodeExists(tx, actor.orgId, r.code, link.v2Id))) return refusedOf('v2 already holds a live code with these 6 characters');
    await loyaltyReplayRepo.updateReplayRedemption(tx, { ...r, id: link.v2Id });
    return 'updated';
  },
  v2Org: async (tx, orgId) => {
    const t = await loyaltyReplayRepo.replayLoyaltyTotals(tx, orgId, 'loyalty_redemption');
    return { count: t.count, amount: t.points, synced: 0 };
  },
  async wipe(tx, actor, link) {
    if (link.v2Table !== 'loyalty_redemptions' || !link.v2Id) return { blocked: 'the link does not name a code' };
    const row = await loyaltyReplayRepo.getRedemptionStatus(tx, actor.orgId, link.v2Id);
    if (!row) return 'wiped';
    if (row.status === 'held') await loyaltyRepo.markCancelled(tx, actor.orgId, link.v2Id);
    else if (row.status === 'applied') await loyaltyRepo.markReleased(tx, actor.orgId, link.v2Id);
    return 'wiped';
  },
};

async function redemptionFields(tx: Tx, actor: Actor, doc: V1Doc): Promise<{ refused: string } | Parameters<typeof loyaltyReplayRepo.insertReplayRedemption>[1]> {
  const id = lastSegment(doc.path);
  const p = parseRedemption(id, doc.data, new Date());
  if (!p.ok) return refusedOf(p.reason);
  const r = p.value;
  const rewardLink = await v1ReplayRepo.getLink(tx, actor.orgId, 'loyalty_reward', `loyaltyRewards/${r.rewardId}`);
  if (!rewardLink || rewardLink.state !== 'landed' || !rewardLink.v2Id) return refusedOf('the reward this code is for is not in v2 (replay the loyalty rewards first)');
  const reward = await loyaltyRepo.getReward(tx, actor.orgId, rewardLink.v2Id);
  if (!reward) return refusedOf('the reward this code is for is not in v2');
  const member = await loyaltyRepo.findMemberByPhone(tx, actor.orgId, r.phone);
  if (!member) return refusedOf('the member this code belongs to is not in v2 (replay the loyalty members first)');
  if (!r.storeId) return refusedOf('the code names no store');
  const storeId = (await storeMap(tx, actor.orgId)).get(r.storeId);
  if (!storeId) return refusedOf('the store this code was used at is not linked to a v2 store ("store not linked")');
  const applied = r.status === 'applied';
  const paid = applied && r.receiptId !== null;
  return {
    orgId: actor.orgId,
    memberId: member.id,
    rewardId: reward.id,
    rewardName: reward.name,
    pointsCost: r.pointsCost,
    rewardKind: reward.kind,
    rewardValue: reward.value,
    code: r.code,
    storeId,
    sessionId: derivedUuid('session', r.sessionId),
    status: r.status,
    expiresAt: r.expiresAt,
    createdAt: r.createdAt,
    appliedAt: applied ? r.appliedAt : null,
    appliedBy: applied ? actor.personId : null,
    // v1 keeps no discount amount on the code: a fixed reward is its value; a percent reward depends on a bill the replay does not hold (0).
    discountCentavos: applied ? (reward.kind === 'fixed' ? pesosToCentavos(reward.value) : 0) : null,
    spentAt: paid ? r.appliedAt : null,
    receiptId: paid ? derivedUuid('receipt', r.receiptId!) : null,
    endedAt: r.status === 'released' || r.status === 'cancelled' ? r.expiresAt : null,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// 5. Logs (the R4 archive does not exist yet: one audit row each)
// ---------------------------------------------------------------------------------------------------------------------
export const loyaltyLogKind: OrgReplayKind = {
  kind: 'loyalty_log',
  label: 'Loyalty activity log',
  order: 5,
  scope: 'org',
  unit: 'points',
  mutable: false,
  wipeGuard: nativeGuard,
  async listOrg(ctx, orgId) {
    const cutoff = Date.now() - LOG_FAILURE_KEEP_DAYS * 86_400_000;
    const out: V1Doc[] = [];
    for (const d of await needReader(ctx).logs()) {
      const p = parseLog(lastSegment(d.path), d.data);
      // Ruling 15: a login-failure row older than 90 days is not archived (and not counted: it is not a v1 record this replay keeps).
      if (p.ok && p.value.failure && p.value.atMs !== null && p.value.atMs < cutoff) continue;
      out.push({ path: `${d.path.slice(0, d.path.lastIndexOf('/'))}/${hashed(orgId, d.path)}`, data: d.data });
    }
    return out;
  },
  v1Amount: () => null,
  async land(tx, actor, doc) {
    const p = parseLog(lastSegment(doc.path), doc.data);
    if (!p.ok) return refusedOf(p.reason);
    const entityId = derivedUuid('log', doc.path);
    // A log archived before a wipe stays (audit rows are append-only); landing it again must not write it twice.
    const there = await auditLogRepo.latestForEntity(tx, actor.orgId, { entity: 'loyalty_logs', entityId, action: 'replay.loyalty_log_archived' });
    if (!there) {
      await auditLogRepo.append(tx, actor.orgId, {
        actorPersonId: actor.personId,
        action: 'replay.loyalty_log_archived',
        storeId: null,
        entityId,
        before: null,
        after: { type: p.value.type, failure: p.value.failure, atMs: p.value.atMs, member: p.value.phone ? loyaltyKeyHash(actor.orgId, `v1:${p.value.phone}`) : null },
        source: 'manual',
      });
    }
    return { v2Table: 'audit_log', v2Id: entityId };
  },
  v2Org: async (tx, orgId) => {
    const t = await loyaltyReplayRepo.replayLoyaltyTotals(tx, orgId, 'loyalty_log');
    return { count: t.count, amount: '0', synced: 0 };
  },
  async wipe() {
    return 'wiped'; // the archive rows are audit rows: append-only, kept; the link goes, and landing again does not write them twice
  },
};

export const LOYALTY_KINDS: Readonly<Record<string, OrgReplayKind>> = {
  [loyaltyRewardKind.kind]: loyaltyRewardKind,
  [loyaltyMemberKind.kind]: loyaltyMemberKind,
  [loyaltyLedgerKind.kind]: loyaltyLedgerKind,
  [loyaltyRedemptionKind.kind]: loyaltyRedemptionKind,
  [loyaltyLogKind.kind]: loyaltyLogKind,
};

