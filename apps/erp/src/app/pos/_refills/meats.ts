/**
 * T-529 R2 - the meats a table can ask for: exactly the refills its PACKAGE lists (`refillItemIds`), named from the menu. Never every refill on the menu:
 * two packages on one floor offer different lists, and a refill that belongs to no package never shows. The server re-checks every one (T-524).
 */
import type { MenuLike } from '../_orders/menu-filter';
import { asStoreMenu } from '../_orders/menu-filter';
import { packageFlavours, refillFlavoursFor } from '@shareat/domain/pos/refill-flavours';

/** T-566: `flavours` are the meat's option values on sale at the store (v1 shows one choice per meat); `flavourRequired` = a group of them has a minimum above 0. */
export interface RefillMeat {
  itemId: string;
  name: string;
  flavours: { id: string; name: string }[];
  flavourRequired: boolean;
  /** T-681 S1: the meat HAS flavour links but none is on sale at this store (no store offer row). The screen says so instead of staying silent. */
  flavoursNotOnSale: boolean;
  /** The size a refill request is made at (the server resolves the default size too): a sold-out mark greys the meat only when it is whole-item or on THIS size. */
  defaultVariantId: string | null;
  /** T-670: a side (rice, cheese) keeps a quantity; a meat is one per request. */
  isSide: boolean;
}

export function refillMeats(menu: MenuLike, packageVariantId: string): RefillMeat[] {
  const m = asStoreMenu(menu);
  const variant = m.items.flatMap((i) => i.variants).find((v) => v.id === packageVariantId);
  const items = new Map(m.items.map((i) => [i.id, i]));
  return (variant?.refillItemIds ?? []).flatMap((itemId) => {
    const item = items.get(itemId);
    if (item === undefined) return [];
    const defaultVariant = item.variants.find((v) => v.isDefault) ?? item.variants[0];
    const groups = defaultVariant?.optionGroups ?? [];
    // T-670 S4 (Ian, 2 Dec 2026: "Only flavours the package allows"): the meat's flavours that THIS package also allows; a package with NO flavour links = no limit, the meat's own flavours (v1; BOSS audit ruling).
    const pkg = packageFlavours(variant);
    const onSale = groups.map((g) => ({ min: g.minSelections, values: refillFlavoursFor(g.values.filter((v) => v.channels.store.orderable), pkg) })).filter((g) => g.values.length > 0);
    return [{ itemId, name: item.name, flavours: onSale.flatMap((g) => g.values.map((v) => ({ id: v.id, name: v.name }))), flavourRequired: onSale.some((g) => g.min > 0), flavoursNotOnSale: !item.refillIsSide && groups.length > 0 && groups.every((g) => !g.values.some((v) => v.channels.store.orderable)), defaultVariantId: defaultVariant?.id ?? null, isSide: item.refillIsSide === true }];
  });
}

const norm = (s: string) => s.trim().toLowerCase();
/**
 * T-643 (v1's sort): the pills whose name matches a seating flavour come first (case and spaces ignored, the package group and the refill group are different value rows),
 * the rest keep their order. Nothing is removed and nothing is chosen for the cashier.
 */
export function flavoursLedBy<F extends { id?: string; name: string }>(flavours: readonly F[], seatFlavours: readonly string[], seatFlavourIds: readonly string[] = []): { flavour: F; seat: boolean }[] {
  const seat = new Set(seatFlavours.map(norm));
  // T-653: with the one flavour list a package's pick and a refill's pill are the SAME value row, so the id decides; the name stays as the fallback for old per-item groups.
  const seatIds = new Set(seatFlavourIds);
  const tagged = flavours.map((flavour) => ({ flavour, seat: (flavour.id !== undefined && seatIds.has(flavour.id)) || seat.has(norm(flavour.name)) }));
  return [...tagged.filter((t) => t.seat), ...tagged.filter((t) => !t.seat)];
}

/** T-681 (Ian: "Other refill" is the side flag): a side (rice, cheese) is listed ONLY on the Other refill tab, never among the meats. */
export function splitRefills(meats: readonly RefillMeat[]): { meats: RefillMeat[]; other: RefillMeat[] } {
  return { meats: meats.filter((m) => !m.isSide), other: meats.filter((m) => m.isSide) };
}
