'use server';

/**
 * T-672 S2 - the server actions of the one-page menu's Packages tab. Thin adapters, as `stores/[storeId]/actions.ts`: the gate lives INSIDE the domain functions
 * (`set_menu_price` / `manage_store_settings` at the store, `manage_menu`), so a row control and the older page refuse exactly the same people.
 *
 * Each returns a result the row shows in words instead of redirecting: an inline edit must keep the person where they are. `revalidatePath` redraws the page.
 */
import { revalidatePath } from 'next/cache';
import { switchVariantOff, switchVariantOn, setKitchenRoute } from '@shareat/domain';
import { refuse } from '@shareat/db';
import { requireActor } from '../../lib/session';
import { isUuid, menuErrorMessage, withOrgPrincipal } from './lib';
import { checkPrices, field, packageSetupFromForm, pricesFromForm, savePackageSetup, type SetupSection } from './package-save';

export type RowResult = { ok: true; message: string } | { ok: false; error: string };

const PATH = '/menu';
const fail = (err: unknown): RowResult => ({ ok: false, error: menuErrorMessage(err) });
const done = (message: string): RowResult => {
  revalidatePath(PATH);
  return { ok: true, message };
};
const needId = (v: string): string => {
  if (!isUuid(v)) throw refuse('menuOnePage: an id is not an id.', 'Reload the page and try again.');
  return v;
};

/** The inline price cell (Enter saves): the package's price rows, the edited one changed, every other row as it was. */
export async function quickPriceAction(fd: FormData): Promise<RowResult> {
  const actor = await requireActor(PATH);
  try {
    const storeId = needId(field(fd, 'storeId'));
    const variantId = needId(field(fd, 'variantId'));
    const prices = pricesFromForm(fd);
    await withOrgPrincipal(actor.orgId, async (tx) => {
      // The field check runs first so a typo is said in words; the domain's own gate still refuses anyone who may not price here.
      checkPrices(prices);
      return switchVariantOn(actor, { storeId, variantId, prices }, tx);
    });
  } catch (err) {
    return fail(err);
  }
  return done('Price saved. The tablets show it within a minute.');
}

/** The on/off switch of a row. `mode` = on (with the prices it already has) or off. */
export async function quickSwitchAction(fd: FormData): Promise<RowResult> {
  const actor = await requireActor(PATH);
  const on = field(fd, 'mode') === 'on';
  try {
    const storeId = needId(field(fd, 'storeId'));
    const variantId = needId(field(fd, 'variantId'));
    await withOrgPrincipal(actor.orgId, async (tx) => {
      if (!on) return switchVariantOff(actor, { storeId, variantId }, tx);
      const prices = pricesFromForm(fd);
      checkPrices(prices);
      return switchVariantOn(actor, { storeId, variantId, prices }, tx);
    });
  } catch (err) {
    return fail(err);
  }
  return done(on ? 'Switched on. The tablets show it within a minute.' : 'Switched off. Past sales are kept.');
}

/** The kitchen select of a row. */
export async function quickKitchenAction(fd: FormData): Promise<RowResult> {
  const actor = await requireActor(PATH);
  try {
    const storeId = needId(field(fd, 'storeId'));
    const menuItemId = needId(field(fd, 'itemId'));
    const stationId = needId(field(fd, 'stationId'));
    await withOrgPrincipal(actor.orgId, (tx) => setKitchenRoute(tx, actor, { storeId, menuItemId, stationId }));
  } catch (err) {
    return fail(err);
  }
  return done('Kitchen station saved.');
}

/** The Edit package window's Save: every changed section, in ONE transaction. */
export async function savePackageSetupAction(fd: FormData): Promise<RowResult> {
  const actor = await requireActor(PATH);
  let sections: SetupSection[];
  try {
    const input = packageSetupFromForm(fd);
    ({ sections } = await withOrgPrincipal(actor.orgId, (tx) => savePackageSetup(tx, actor, input)));
  } catch (err) {
    return fail(err);
  }
  return done(sections.length === 0 ? 'Nothing was changed.' : 'Saved. The tablets show it within a minute.');
}
