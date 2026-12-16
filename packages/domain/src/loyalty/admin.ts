/**
 * T-734 S2 - the ERP side of loyalty: the reward catalogue, each store's switch and the programme summary (`/loyalty`). docs/tasks/734-loyalty-c8.md rulings 3, 11.
 *
 * Every function authorizes `manage_loyalty` FIRST. The earn rate, code minutes, master switch and sign-in limits are business RULES edited at Business rules > Loyalty (audited there,
 * `business_rule.changed`); this page shows their current values and links to them. Rewards, their per-store offer and the per-store switch are edited here, audited with ids and numbers.
 */
import { authorize, type Actor } from '@shareat/auth';
import { toBusinessDate } from '@shareat/core/datetime';
import { compareDecimal, decimal } from '@shareat/core/money';
import { auditLogRepo, loyaltyRepo, storesRepo, type Tx } from '@shareat/db';
import { refuse } from '../shared/refusal';
import { readLoyaltyRules, type LoyaltyRules } from './rules';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface RewardView {
  readonly id: string;
  readonly name: string;
  readonly description: string | null;
  readonly pointsCost: number;
  readonly kind: 'fixed' | 'percent';
  readonly value: string;
  readonly active: boolean;
  readonly sortOrder: number;
  readonly maxPerVisit: number;
  readonly maxClaimsPerStore: number | null;
  /** Store ids on the allow-list (offered true) and store ids that opted out (offered false). */
  readonly onlyAtStoreIds: readonly string[];
  readonly optedOutStoreIds: readonly string[];
}

export interface LoyaltyAdminView {
  readonly rules: LoyaltyRules;
  readonly rewards: readonly RewardView[];
  readonly stores: readonly { id: string; name: string; enabled: boolean }[];
  readonly summary: { members: number; pointsOutstanding: number; earnedThisMonth: number; redeemedThisMonth: number; discountCentavosThisMonth: number };
}

export async function loadLoyaltyAdmin(tx: Tx, actor: Actor): Promise<LoyaltyAdminView> {
  await authorize(tx, actor, 'manage_loyalty', {});
  const today = toBusinessDate();
  const monthStart = new Date(`${today.slice(0, 7)}-01T00:00:00+08:00`);
  const [rules, rewards, perStore, switches, stores, summary] = await Promise.all([
    readLoyaltyRules(tx, actor.orgId, today),
    loyaltyRepo.listRewards(tx, actor.orgId),
    loyaltyRepo.listRewardStores(tx, actor.orgId),
    loyaltyRepo.listStoreSwitches(tx, actor.orgId),
    storesRepo.listForOrg(tx, actor.orgId),
    loyaltyRepo.summary(tx, actor.orgId, monthStart),
  ]);
  const on = new Map(switches.map((s) => [s.storeId, s.enabled]));
  return {
    rules,
    rewards: rewards.map((r) => ({
      id: r.id, name: r.name, description: r.description, pointsCost: r.pointsCost, kind: r.kind, value: r.value, active: r.active, sortOrder: r.sortOrder, maxPerVisit: r.maxPerVisit, maxClaimsPerStore: r.maxClaimsPerStore,
      onlyAtStoreIds: perStore.filter((p) => p.rewardId === r.id && p.offered).map((p) => p.storeId),
      optedOutStoreIds: perStore.filter((p) => p.rewardId === r.id && !p.offered).map((p) => p.storeId),
    })),
    stores: stores.map((s) => ({ id: s.id, name: s.name, enabled: on.get(s.id) === true })),
    summary,
  };
}

export interface SaveRewardInput {
  /** Omit to add a reward. */
  readonly id?: string;
  readonly name: string;
  readonly description?: string | null;
  readonly pointsCost: number;
  readonly kind: 'fixed' | 'percent';
  /** Pesos (fixed, up to two decimals) or a whole percent 1-100. */
  readonly value: string;
  readonly active: boolean;
  readonly sortOrder?: number;
  readonly maxPerVisit: number;
  /** null / omitted = unlimited. */
  readonly maxClaimsPerStore?: number | null;
  /** Only these stores offer it (empty = every store). */
  readonly onlyAtStoreIds?: readonly string[];
  /** These stores opted out (always wins). */
  readonly optedOutStoreIds?: readonly string[];
}

const wholeIn = (raw: unknown, min: number, max: number, what: string): number => {
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < min || raw > max) throw refuse(`loyalty: ${what} out of range`, `${what} must be a whole number from ${min} to ${max}.`);
  return raw;
};

/** Adds or edits a reward and its per-store offer. A live code keeps the reward as it was when the code was made. */
export async function saveLoyaltyReward(tx: Tx, actor: Actor, input: SaveRewardInput): Promise<{ id: string }> {
  await authorize(tx, actor, 'manage_loyalty', {});
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (name.length < 1 || name.length > 80) throw refuse('loyalty: reward name', 'Give the reward a name of 1 to 80 characters.');
  const description = typeof input.description === 'string' && input.description.trim() !== '' ? input.description.trim().slice(0, 300) : null;
  const pointsCost = wholeIn(input.pointsCost, 1, 1_000_000, 'Points needed');
  if (input.kind !== 'fixed' && input.kind !== 'percent') throw refuse('loyalty: reward kind', 'Choose pesos off or percent off.');
  const valueText = typeof input.value === 'string' ? input.value.trim() : '';
  if (input.kind === 'fixed') {
    if (!/^\d{1,6}(\.\d{1,2})?$/.test(valueText) || /^0+(\.0+)?$/.test(valueText)) throw refuse('loyalty: fixed value', 'Enter the pesos off, like 50 or 25.50, more than zero.');
  } else if (!/^\d{1,3}$/.test(valueText) || compareDecimal(decimal(valueText, '12,2'), decimal('1', '12,2')) < 0 || compareDecimal(decimal(valueText, '12,2'), decimal('100', '12,2')) > 0) {
    throw refuse('loyalty: percent value', 'Enter a percent from 1 to 100.');
  }
  const maxPerVisit = wholeIn(input.maxPerVisit, 1, 100, 'Times per visit');
  const cap = input.maxClaimsPerStore === null || input.maxClaimsPerStore === undefined ? null : wholeIn(input.maxClaimsPerStore, 1, 10_000_000, 'Most claims per store');
  const sortOrder = input.sortOrder === undefined ? 0 : wholeIn(input.sortOrder, -10_000, 10_000, 'Order');
  const only = [...new Set((input.onlyAtStoreIds ?? []).map((s) => String(s).toLowerCase()))];
  const out = [...new Set((input.optedOutStoreIds ?? []).map((s) => String(s).toLowerCase()))].filter((s) => !only.includes(s));
  const known = new Set((await storesRepo.listForOrg(tx, actor.orgId)).map((s) => s.id));
  for (const s of [...only, ...out]) if (!UUID.test(s) || !known.has(s)) throw refuse('loyalty: unknown store', 'One of the chosen stores does not exist.');

  const fields = { name, description, pointsCost, kind: input.kind, value: decimal(valueText, '12,2'), active: input.active === true, sortOrder, imageFileId: null, maxPerVisit, maxClaimsPerStore: cap };
  let rewardId: string;
  let before: unknown = null;
  if (input.id !== undefined) {
    if (!UUID.test(input.id)) throw refuse('loyalty: reward id', 'That reward does not exist.');
    const old = await loyaltyRepo.getReward(tx, actor.orgId, input.id, true);
    if (!old) throw refuse('loyalty: missing reward', 'That reward does not exist.');
    before = { pointsCost: old.pointsCost, kind: old.kind, value: old.value, active: old.active };
    await loyaltyRepo.updateReward(tx, actor.orgId, old.id, { ...fields, imageFileId: old.imageFileId });
    rewardId = old.id;
  } else {
    rewardId = await loyaltyRepo.insertReward(tx, actor.orgId, actor.personId, fields);
  }
  await loyaltyRepo.setRewardStores(tx, actor.orgId, rewardId, [...only.map((storeId) => ({ storeId, offered: true })), ...out.map((storeId) => ({ storeId, offered: false }))]);
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
 action: 'loyalty.reward_saved',
 storeId: null, entityId: rewardId, before,
    after: { pointsCost, kind: input.kind, value: fields.value, active: fields.active, maxPerVisit, maxClaimsPerStore: cap, onlyAt: only.length, optedOut: out.length }, source: 'web',
  });
  return { id: rewardId };
}

/** Turns loyalty on or off for one store (the master rule must also be on). Audited at the store. */
export async function setLoyaltyStoreSwitch(tx: Tx, actor: Actor, input: { storeId: string; enabled: boolean }): Promise<void> {
  await authorize(tx, actor, 'manage_loyalty', {});
  if (typeof input.storeId !== 'string' || !UUID.test(input.storeId)) throw refuse('loyalty: store id', 'That store does not exist.');
  if ((await loyaltyRepo.storeName(tx, actor.orgId, input.storeId)) === null) throw refuse('loyalty: unknown store', 'That store does not exist.');
  const was = await loyaltyRepo.storeSwitchOn(tx, actor.orgId, input.storeId);
  await loyaltyRepo.setStoreSwitch(tx, actor.orgId, input.storeId, input.enabled === true, actor.personId);
  await auditLogRepo.append(tx, actor.orgId, { actorPersonId: actor.personId,
 action: 'loyalty.store_switched',
 storeId: input.storeId, entityId: input.storeId, before: { enabled: was }, after: { enabled: input.enabled === true }, source: 'web' });
}
