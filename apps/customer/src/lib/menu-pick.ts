import { add, type Money } from '@shareat/core/money';
import type { MenuOptionGroup, MenuVariant } from '@/data/types';

/**
 * T-722 rule 5 - the option sheet's rules, pure: what a size and its choice groups allow, enforced on the phone (the server re-checks in C3).
 * Money is shown, never summed into a payable: `displayTotal` is for the sheet's button label only and goes through the money helpers.
 */

export type Choices = Readonly<Record<string, readonly string[]>>;

/** Words for a group's rule: "Pick 1", "Pick up to 2", "Pick 1 to 2". */
export function ruleText(g: Pick<MenuOptionGroup, 'min' | 'max'>): string {
  if (g.min === g.max) return `Pick ${g.min}`;
  if (g.min === 0) return `Pick up to ${g.max}`;
  return `Pick ${g.min} to ${g.max}`;
}

/** The group names that still need a pick (fewer than `min` chosen). Empty = the sheet may add. */
export function missingGroups(variant: Pick<MenuVariant, 'optionGroups'>, choices: Choices): string[] {
  return variant.optionGroups.filter((g) => (choices[g.id]?.length ?? 0) < g.min).map((g) => g.name);
}

/** Toggles one value in a group, holding the group's own maximum: a single group swaps its pick, a multi group refuses a pick past `max`. Returns a new object. */
export function toggleChoice(group: Pick<MenuOptionGroup, 'id' | 'mode' | 'max'>, choices: Choices, valueId: string): Choices {
  const have = choices[group.id] ?? [];
  if (have.includes(valueId)) return { ...choices, [group.id]: have.filter((v) => v !== valueId) };
  if (group.mode === 'single' || group.max === 1) return { ...choices, [group.id]: [valueId] };
  if (have.length >= group.max) return choices;
  return { ...choices, [group.id]: [...have, valueId] };
}

/** Every chosen value id, flat and sorted (a cart line's `optionIds`). */
export const flatChoices = (choices: Choices): string[] => Object.values(choices).flat().sort();

/** The size's price plus the chosen changes, through the money helpers (never float). Null for a size with no price (a refill). Display only. */
export function displayTotal(variant: Pick<MenuVariant, 'price' | 'optionGroups'>, choices: Choices): Money | null {
  if (variant.price === null) return null;
  const parts: Money[] = [variant.price];
  for (const g of variant.optionGroups) for (const v of g.values) if (choices[g.id]?.includes(v.id)) parts.push(v.priceDelta);
  return add(...parts);
}

/** Does adding this item need the sheet? More than one size to pick from, or any choice group on a size. */
export function needsSheet(variants: readonly MenuVariant[]): boolean {
  return variants.length > 1 || variants.some((v) => v.optionGroups.length > 0);
}

/**
 * T-738 rule 7 - which size the item sheet has picked when it opens. The usual choice is pre-picked ONLY where the menu data marks one (`isDefault`); a lone size is the only choice there is.
 * Nothing is ever invented: with several sizes and no mark, nothing is picked and the diner chooses. A sold-out size is never pre-picked.
 */
export function initialVariantId(variants: readonly MenuVariant[]): string | null {
  const open = variants.filter((v) => !v.soldOut);
  if (variants.length === 1) return open[0]?.id ?? null;
  return open.find((v) => v.isDefault === true)?.id ?? null;
}
