/**
 * T-670 S4 - which flavours a refill offers. Ian, 2 Dec 2026: "Only flavours the package allows".
 * A refill meat offers (its own allowed flavours) INTERSECTED WITH (the flavours the table's package allows). BOSS ruling (audit, 3 Dec 2026, v1-faithful): a package with NO flavour links is "no limit" (v1), so its refills keep the meat's own flavours as before S4;
 * links sharing none of the meat's give a plain refill. Pure and DB-free: the domain (requestRefill) and the tablet (Refills tab) both use it.
 * A flavour matches by id (the one flavour list, T-653) or, for stores still on old per-item groups, by name (case and spaces ignored).
 */
export interface FlavourRef {
  id: string;
  name: string;
}
const nameKey = (n: string): string => n.replace(/\s+/g, '').toLowerCase();

/** The flavours a package variant allows: every value of every option group it carries (the menu projection already limits them to its ticked ones and drops what is not on sale). */
export function packageFlavours(variant: { optionGroups: readonly { values: readonly FlavourRef[] }[] } | undefined): FlavourRef[] {
  return (variant?.optionGroups ?? []).flatMap((g) => g.values.map((v) => ({ id: v.id, name: v.name })));
}

/** Is this flavour one the package allows? */
export function packageAllows(pkg: readonly FlavourRef[], f: FlavourRef): boolean {
  if (pkg.length === 0) return true; // no flavour links on the package = no limit (v1)
  return pkg.some((p) => p.id === f.id || nameKey(p.name) === nameKey(f.name));
}

/** The refill's own flavours that the package also allows, in the refill's order. */
export function refillFlavoursFor<F extends FlavourRef>(own: readonly F[], pkg: readonly FlavourRef[]): F[] {
  return own.filter((f) => packageAllows(pkg, f));
}
