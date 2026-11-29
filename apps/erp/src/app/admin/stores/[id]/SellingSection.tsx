import { typedFor } from '@/lib/keep-typing';
import { ChargeOptionsSection } from '../../pos-tablets/ChargeOptionsSection';
import { ChargesSection } from '../../pos-tablets/ChargesSection';
import { DiscountsSection } from '../../pos-tablets/DiscountsSection';
import { TablesSection } from '../../pos-tablets/TablesSection';
import { loadChargeOptions, loadCopyStores, loadDiscounts, loadStoreCharges, loadTables } from '../../pos-tablets/lib';
import type { Actor } from '@shareat/auth';

/**
 * T-655 (Ian, 28 and 29 Nov 2026: "it must be under store setting"): "Selling at this store" - the store's Tables (with names), Discounts (with Copy to other stores) and Charges.
 * They were on `/admin/pos-tablets`; each is rendered on THIS page only. Every section keeps the capability it always had and hides its controls without it
 * (`manage_store_settings` at the store for Tables, Discounts and the store's charge switches; `manage_menu` for the brand's charge list); the domain gates every write again.
 * The actions send the person back here.
 */
export async function SellingSection({
  actor,
  store,
  typedOf,
}: {
  actor: Actor;
  store: { id: string; name: string };
  /** The page passes `(id) => typedFor(sp, CHARGE_OPTION_EDIT, id, personId)` so the keep-typing guard (T-389 G10b) still sees `typedFor` in a `page.tsx`. */
  typedOf: (chargeOptionId: string) => ReturnType<typeof typedFor>;
}) {
  const discounts = await loadDiscounts(actor, store.id);
  const chargeOptions = await loadChargeOptions(actor);
  const charges = await loadStoreCharges(actor, store.id);
  const tables = await loadTables(actor, store.id);
  const copyStores = discounts.canManage ? await loadCopyStores(actor, store.id) : null;
  // T-389: a refused Edit of a charge reopens it with what was typed.
  const chargeTyped = Object.fromEntries(chargeOptions.options.map((o) => [o.id, typedOf(o.id)]));
  return (
    <section data-selling className="space-y-4">
      <h2 className="text-lg font-semibold">Selling at this store</h2>
      <TablesSection store={store} active={tables.active} retired={tables.retired} canManage={tables.canManage} />
      <DiscountsSection store={store} presets={discounts.presets} canManage={discounts.canManage} copyStores={copyStores} />
      <ChargeOptionsSection options={chargeOptions.options} canManage={chargeOptions.canManage} storeId={store.id} typedOf={chargeTyped} />
      <ChargesSection store={store} rows={charges.rows} canManage={charges.canManage} />
    </section>
  );
}
