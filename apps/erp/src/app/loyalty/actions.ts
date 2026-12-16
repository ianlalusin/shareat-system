'use server';

/**
 * Server actions for `/loyalty`. T-734 S2. The gate (`manage_loyalty`) and every refusal sentence live in the domain; an action reads the form, calls once in one transaction
 * and redirects AFTER its `try`.
 */
import { authorize } from '@shareat/auth';
import { assertFieldRules, saveLoyaltyReward, setLoyaltyStoreSwitch } from '@shareat/domain';
import { LOYALTY_REWARD_RULES } from '@shareat/domain/field-rules';
import { revalidatePath } from 'next/cache';
import { requireActor } from '../../lib/session';
import { errorMessage } from '../../lib/constraint-messages';
import { redirectWithFlash } from '../../lib/flash';
import { withActorPrincipal } from '../expenses/lib';

const PAGE = '/loyalty';

function str(fd: FormData, key: string): string {
  const v = fd.get(key);
  return typeof v === 'string' ? v.trim() : '';
}

const ids = (fd: FormData, key: string): string[] => fd.getAll(key).filter((s): s is string => typeof s === 'string' && s !== '');

export async function saveRewardAction(fd: FormData): Promise<void> {
  const actor = await requireActor(PAGE);
  const id = str(fd, 'reward');
  try {
    await withActorPrincipal(actor.orgId, actor.personId, async (tx) => {
      await authorize(tx, actor, 'manage_loyalty', {});
      const checked = assertFieldRules(LOYALTY_REWARD_RULES, fd);
      const cap = checked.maxClaimsPerStore;
      return saveLoyaltyReward(tx, actor, {
        ...(id === '' ? {} : { id }),
        name: checked.name ?? '',
        description: checked.description,
        pointsCost: Number(checked.pointsCost),
        kind: str(fd, 'kind') === 'percent' ? 'percent' : 'fixed',
        value: checked.value ?? '',
        active: str(fd, 'active') !== 'off',
        maxPerVisit: Number(checked.maxPerVisit),
        maxClaimsPerStore: cap === null || cap === undefined || cap === '' ? null : Number(cap),
        onlyAtStoreIds: ids(fd, 'onlyAt'),
        optedOutStoreIds: ids(fd, 'optOut'),
      });
    });
  } catch (err) {
    return await redirectWithFlash(PAGE, {}, { error: errorMessage(err) });
  }
  revalidatePath(PAGE);
  return await redirectWithFlash(PAGE, {}, { ok: id === '' ? 'The reward is added.' : 'The reward is saved. Codes already made keep the reward as it was.' });
}

export async function storeSwitchAction(fd: FormData): Promise<void> {
  const actor = await requireActor(PAGE);
  const enabled = str(fd, 'enabled') === 'on';
  try {
    await withActorPrincipal(actor.orgId, actor.personId, (tx) => setLoyaltyStoreSwitch(tx, actor, { storeId: str(fd, 'store'), enabled }));
  } catch (err) {
    return await redirectWithFlash(PAGE, {}, { error: errorMessage(err) });
  }
  revalidatePath(PAGE);
  return await redirectWithFlash(PAGE, {}, { ok: enabled ? 'Loyalty is on at that store.' : 'Loyalty is off at that store. Nobody earns or spends points there.' });
}
