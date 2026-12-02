/**
 * T-670 S4 - which flavours a refill offers. Ian, 2 Dec 2026: "Only flavours the package allows".
 * A refill meat offers (its own allowed flavours) INTERSECTED WITH (the flavours the table's package allows). A package with none ticked: refills offer no flavour at all
 * (a plain refill; the flavour step is skipped, never a required picker with nothing in it). Pure and DB-free: the domain (requestRefill) and the tablet (Refills tab) both use it.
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
  return pkg.some((p) => p.id === f.id || nameKey(p.name) === nameKey(f.name));
}

/** The refill's own flavours that the package also allows, in the refill's order. */
export function refillFlavoursFor<F extends FlavourRef>(own: readonly F[], pkg: readonly FlavourRef[]): F[] {
  return own.filter((f) => packageAllows(pkg, f));
}
