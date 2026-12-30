'use server';

/**
 * Server actions for cost-based menu pricing on /prices?tab=menu (Phase 2 of docs/tasks/menu-cost-pricing-ux.md).
 * Kept in its own file so /prices/actions.ts stays focused on the original offer actions (t647-prices-table).
 */
import { authorize, can } from '@shareat/auth';
import {
  applyFlaggedCostPrice,
  assertFieldRules,
  assertVariantHasKitchenToSwitchOn,
  saveVariantCostPricing,
  type CostRuleMode,
} from '@shareat/domain';
import { MENU_COST_PRICING_RULES } from '@shareat/domain/field-rules';
import { redirectWithFlash } from '@/lib/flash';
import { requireActor } from '../../lib/session';
import { isUuid, menuErrorMessage, opt, requireId, str, withOrgPrincipal } from '../menu/lib';

const PATH = '/prices';
const TAB = { tab: 'menu' } as const;
const CHOOSE_STORE = 'Choose a store.';

export async function saveCostPricingAction(fd: FormData): Promise<void> {
  const actor = await requireActor(PATH);
  const storeId = str(fd, 'storeId');
  if (!isUuid(storeId)) return await redirectWithFlash(PATH, TAB, { error: CHOOSE_STORE });
  try {
    await withOrgPrincipal(actor.orgId, (tx) => authorize(tx, actor, 'set_menu_price', { storeId }));
    const variantId = requireId(fd, 'variantId', 'Choose a variant.');
    const manualCost = opt(fd, 'manualCost') ?? null;
    const rawMode = opt(fd, 'costRuleMode');
    const costRuleMode: CostRuleMode | null =
      rawMode === 'fixed_markup' || rawMode === 'percent_markup' ? rawMode : null;
    const costRuleValue = opt(fd, 'costRuleValue') ?? null;
    const activeSource = str(fd, 'activeSource') === 'cost_rule' ? 'cost_rule' : 'manual';
    // The window fills in the live price. Sent back as it was filled in, it is not a typed price (DEF-1111): null = leave the price alone.
    const typedPrice = opt(fd, 'manualPrice') ?? null;
    const manualPrice = typedPrice === (opt(fd, 'filledPrice') ?? null) ? null : typedPrice;
    const inheritMainPrice = fd.get('inheritMainPrice') === 'on' || fd.get('inheritMainPrice') === 'true';
    await withOrgPrincipal(actor.orgId, async (tx) => {
      if (await can(tx, actor, 'set_menu_price', { storeId })) assertFieldRules(MENU_COST_PRICING_RULES, fd);
      if (activeSource === 'cost_rule' || manualPrice !== null) {
        await assertVariantHasKitchenToSwitchOn(tx, actor.orgId, { storeId, variantId });
      }
      return saveVariantCostPricing(
        actor,
        {
          storeId,
          variantId,
          manualCost,
          costRuleMode,
          costRuleValue,
          activeSource,
          manualPrice,
          inheritMainPrice,
        },
        tx,
      );
    });
  } catch (err) {
    return await redirectWithFlash(PATH, { ...TAB, store: storeId }, { error: menuErrorMessage(err) });
  }
  return await redirectWithFlash(PATH, { ...TAB, store: storeId }, { ok: 'Cost and price setup saved.' });
}

export async function applyFlaggedCostPriceAction(fd: FormData): Promise<void> {
  const actor = await requireActor(PATH);
  const storeId = str(fd, 'storeId');
  if (!isUuid(storeId)) return await redirectWithFlash(PATH, TAB, { error: CHOOSE_STORE });
  try {
    const variantId = requireId(fd, 'variantId', 'Choose a variant.');
    await withOrgPrincipal(actor.orgId, (tx) => applyFlaggedCostPrice(actor, { storeId, variantId }, tx));
  } catch (err) {
    return await redirectWithFlash(PATH, { ...TAB, store: storeId }, { error: menuErrorMessage(err) });
  }
  return await redirectWithFlash(PATH, { ...TAB, store: storeId }, { ok: 'Flagged cost-based price applied.' });
}
