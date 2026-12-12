import { ITEM_KINDS, type ItemKind } from '@shareat/db/schema';

export { arrangeFamilies, type FamilyRow } from './arrange-families';

/** T-443 R3. `?kind=` is read against the one list of kinds; anything else (including a missing value) means "all". */
export function parseKindFilter(value: string | undefined): ItemKind | undefined {
  return (ITEM_KINDS as readonly string[]).includes(value ?? '') ? (value as ItemKind) : undefined;
}
