/**
 * T-672 S2 - the ONE save of the Edit package window, and the form parsing the one-page menu's actions share.
 *
 * No new rule lives here. `savePackageSetup` calls the domain functions the older pages call (`switchVariantOn`, `setKitchenRoute`, `editMenuItem`,
 * `setPackageRefills`, `setAllowedFlavours`), each with its own gate and its own audit row, in the CALLER'S one transaction: a refusal anywhere rolls the whole
 * window back, so a half-saved package cannot exist. Only the sections the person changed are sent, so a person who may change prices but not refills is
 * never refused for a refill they did not touch.
 */
import { assertFieldRules, allowedFlavoursOf, editMenuItem, setAllowedFlavours, setKitchenRoute, setPackageRefills, switchVariantOn, type SwitchPrice } from '@shareat/domain';
import { MENU_PRICE_RULES } from '@shareat/domain/field-rules';
import { can, type Actor } from '@shareat/auth';
import { menuRepo, refuse, type Tx } from '@shareat/db';
import { isUuid } from './lib';
import { clampLimits } from './setup-helpers';

export const SETUP_SECTIONS = ['price', 'kitchen', 'sort', 'refills', 'flavours', 'name'] as const;
export type SetupSection = (typeof SETUP_SECTIONS)[number];

export interface PackageSetupInput {
  storeId: string;
  itemId: string;
  /** Every active variant of the package; refills and flavours go to all of them. */
  variantIds: string[];
  /** The variant whose prices the window edits. */
  mainVariantId: string;
  sections: SetupSection[];
  prices?: SwitchPrice[];
  stationId?: string;
  sortOrder?: number;
  name?: string;
  refillItemIds?: string[];
  flavourIds?: string[];
  /** Guests must pick this few / this many flavours (a package that had none starts at 1 to 3). */
  flavourMin?: number;
  flavourMax?: number;
}

const text = (fd: FormData, key: string): string[] => fd.getAll(key).map((v) => (typeof v === 'string' ? v.trim() : ''));
export const field = (fd: FormData, key: string): string => text(fd, key)[0] ?? '';

/** The price rows: `slot` (a menu hour's id, or `all`), `amount`, `bundle` and `extra` repeat once per row in the same order. A blank amount = not sold at that time. */
export function pricesFromForm(fd: FormData): SwitchPrice[] {
  const [slots, amounts, bundles, extras] = [text(fd, 'slot'), text(fd, 'amount'), text(fd, 'bundle'), text(fd, 'extra')];
  return slots.map((slot, i) => {
    if (slot !== 'all' && !isUuid(slot)) throw refuse('menuOnePage: slot is not an id.', 'Reload the page and try again.');
    const amount = amounts[i] || undefined;
    const heads = bundles[i] || undefined;
    const extra = extras[i] || undefined;
    return {
      daypartId: slot === 'all' ? null : slot,
      ...(amount !== undefined ? { amount } : {}),
      ...(heads !== undefined ? { bundleHeads: Number(heads) } : {}),
      ...(extra !== undefined ? { extraHeadAmount: extra } : {}),
    };
  });
}

/**
 * The field check, AFTER the gate (T-440 S9 iii, as `switchOnAction`): a person who may not price at this store is refused by the capability first, never told
 * about a typo in a form they cannot use.
 */
export async function checkPricesAfterGate(tx: Tx, actor: Actor, storeId: string, prices: readonly SwitchPrice[]): Promise<void> {
  if (await can(tx, actor, 'set_menu_price', { storeId })) checkPrices(prices);
}

/** The same field check the older price form runs, in words. */
export function checkPrices(prices: readonly SwitchPrice[]): void {
  for (const p of prices) {
    assertFieldRules(MENU_PRICE_RULES, { amount: p.amount ?? '', bundleHeads: p.bundleHeads === undefined || p.bundleHeads === null ? '' : String(p.bundleHeads), extraHeadAmount: p.extraHeadAmount ?? '' });
  }
}

export function packageSetupFromForm(fd: FormData): PackageSetupInput {
  const sections = text(fd, 'section').filter((s): s is SetupSection => (SETUP_SECTIONS as readonly string[]).includes(s));
  const sort = field(fd, 'sortOrder');
  const station = field(fd, 'stationId');
  const ids = (key: string): string[] => text(fd, key).filter((v) => v !== '');
  const input: PackageSetupInput = {
    storeId: field(fd, 'storeId'),
    itemId: field(fd, 'itemId'),
    variantIds: ids('variantId'),
    mainVariantId: field(fd, 'mainVariantId'),
    sections,
  };
  if (sections.includes('price')) input.prices = pricesFromForm(fd);
  if (sections.includes('kitchen')) input.stationId = station;
  if (sections.includes('sort')) {
    if (!/^\d{1,6}$/.test(sort)) throw refuse('savePackageSetup: sort order is not a whole number.', 'The sort order must be a whole number, like 30.');
    input.sortOrder = Number(sort);
  }
  if (sections.includes('name')) {
    const name = field(fd, 'name');
    if (name === '') throw refuse('savePackageSetup: empty package name.', 'Enter a package name.');
    input.name = name;
  }
  if (sections.includes('refills')) input.refillItemIds = ids('refillItemIds');
  if (sections.includes('flavours')) {
    input.flavourIds = ids('flavourIds');
    const [lo, hi] = [field(fd, 'flavourMin'), field(fd, 'flavourMax')];
    if (lo !== '') input.flavourMin = Number(lo);
    if (hi !== '') input.flavourMax = Number(hi);
  }
  return input;
}

export async function savePackageSetup(tx: Tx, actor: Actor, input: PackageSetupInput): Promise<{ sections: SetupSection[]; notes: string[] }> {
  for (const id of [input.storeId, input.itemId, input.mainVariantId, ...input.variantIds]) {
    if (!isUuid(id)) throw refuse('savePackageSetup: an id is not an id.', 'Reload the page and try again.');
  }
  const item = await menuRepo.getItem(tx, actor.orgId, input.itemId);
  if (!item || item.itemType !== 'package') throw refuse('savePackageSetup: not a package.', 'This is not a package. Reload the page and try again.');
  for (const vid of input.variantIds) {
    const v = await menuRepo.getVariant(tx, actor.orgId, vid);
    if (!v || v.menuItemId !== item.id) throw refuse('savePackageSetup: a variant belongs to another item.', 'Reload the page and try again.');
  }
  if (!input.variantIds.includes(input.mainVariantId)) throw refuse('savePackageSetup: the main variant is not listed.', 'Reload the page and try again.');
  const done: SetupSection[] = [];
  const notes: string[] = [];
  const has = (s: SetupSection): boolean => input.sections.includes(s);

  // T-702: the kitchen is written BEFORE the price, so one save that picks a kitchen and a price switches the package on (it needs a kitchen).
  // `done` keeps the screen order: price, then kitchen.
  if (has('kitchen')) {
    if (!input.stationId || !isUuid(input.stationId)) throw refuse('savePackageSetup: no station chosen.', 'Pick a kitchen station.');
    await setKitchenRoute(tx, actor, { storeId: input.storeId, menuItemId: item.id, stationId: input.stationId });
  }
  if (has('price')) {
    const prices = input.prices ?? [];
    await checkPricesAfterGate(tx, actor, input.storeId, prices);
    // A package that is off is switched on by saving a price: that is what `switchVariantOn` is, and the window says so.
    await switchVariantOn(actor, { storeId: input.storeId, variantId: input.mainVariantId, prices }, tx);
    done.push('price');
  }
  if (has('kitchen')) done.push('kitchen');
  if (has('sort')) {
    await editMenuItem(actor, { id: item.id, sortOrder: input.sortOrder ?? item.sortOrder }, tx);
    done.push('sort');
  }
  if (has('name')) {
    await editMenuItem(actor, { id: item.id, name: input.name! }, tx);
    done.push('name');
  }
  if (has('refills')) {
    for (const vid of input.variantIds) {
      // A retired refill is never re-sent: it is dropped (the set REPLACES the old one, so its link goes) and said so in the note.
      const keep: string[] = [];
      for (const id of new Set(input.refillItemIds ?? [])) {
        const r = await menuRepo.getItem(tx, actor.orgId, id);
        if (r && r.status !== 'active') notes.push(`Retired refill ${r.name} removed`);
        else keep.push(id);
      }
      for (const id of await menuRepo.refillItemIdsOfPackage(tx, actor.orgId, vid)) {
        const r = await menuRepo.getItem(tx, actor.orgId, id);
        if (r && r.status !== 'active' && !keep.includes(id)) notes.push(`Retired refill ${r.name} removed`);
      }
      await setPackageRefills(actor, { packageVariantId: vid, refillItemIds: keep }, tx);
    }
    done.push('refills');
  }
  if (has('flavours')) {
    const wanted = input.flavourIds ?? [];
    for (const vid of input.variantIds) {
      const was = await allowedFlavoursOf(tx, actor.orgId, { variantId: vid });
      const limits = clampLimits(input.flavourMin ?? was.min, input.flavourMax ?? was.max, wanted.length);
      await setAllowedFlavours(actor, { variantId: vid, optionValueIds: wanted, ...(wanted.length > 0 ? limits : {}) }, tx);
    }
    done.push('flavours');
  }
  return { sections: done, notes: [...new Set(notes)] };
}
