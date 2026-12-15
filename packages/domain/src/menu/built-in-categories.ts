/**
 * Packages, refills and flavours are basic business assets, not categories the owner arranges (Ian, 15 Dec 2026).
 * The data keeps them as categories (the POS and the v1 replay group by them); the owner never sees or edits them in Menu > Categories.
 */
import type { Actor } from '@shareat/auth';
import { menuRepo, type Tx } from '@shareat/db';
import { refuse } from '../shared/refusal';
import { audit } from './shared';
import { MENU_ORDER_STEP } from './order';

export type BuiltInCategoryKind = 'package' | 'refill' | 'flavour';

/**
 * shortcut: identified by name (no schema column); rename into or out of these names is refused so the name stays stable; upgrade to a column if a fourth built-in appears.
 * Trimmed, case-ignored, singular or plural, flavor or flavour.
 */
export function builtInCategoryKind(name: string): BuiltInCategoryKind | null {
  const m = /^(package|refill|flavou?r)s?$/.exec(name.trim().replace(/\s+/g, ' ').toLowerCase());
  if (!m) return null;
  return m[1] === 'package' ? 'package' : m[1] === 'refill' ? 'refill' : 'flavour';
}

const CANONICAL_NAME: Record<BuiltInCategoryKind, string> = { package: 'Packages', refill: 'Refills', flavour: 'Flavours' };

export const BUILT_IN_NAME_REFUSAL = (name: string): string =>
  `"${name}" is a built-in group (packages, refills and flavours have their own tabs), so it cannot be added, renamed or retired as a category.`;

/** The built-in category of a kind: the org's one active category with that name, made (with its audit row) when there is none. */
export async function ensureBuiltInCategory(trx: Tx, actor: Actor, kind: BuiltInCategoryKind): Promise<{ id: string }> {
  const have = (await menuRepo.listCategoriesOfOrg(trx, actor.orgId)).filter((c) => builtInCategoryKind(c.name) === kind);
  const live = have.find((c) => c.status === 'active');
  if (live) return { id: live.id };
  if (have.length > 0) {
    throw refuse(
      `ensureBuiltInCategory: the ${kind} category "${have[0]!.name}" is retired.`,
      `The built-in "${have[0]!.name}" group is retired, so nothing can be added to it. Ask for it to be brought back first.`,
    );
  }
  const row = await menuRepo.insertCategory(trx, {
    orgId: actor.orgId,
    name: CANONICAL_NAME[kind],
    sortOrder: await menuRepo.nextSortOrder(trx, { kind: 'categories', orgId: actor.orgId }, MENU_ORDER_STEP),
    createdBy: actor.personId,
  });
  await audit(trx, actor, 'menu_category_create', null, row.id, null, row);
  return { id: row.id };
}
