# Spec: Menu Cost-Based Pricing Table (`/menu`)

> **Status:** Approved by Ian (30 Dec 2026) — **migration number not yet reserved** (next free on `origin/main` is `0370` after `0369_def1107_remittance_alloc_account.sql`).
> **Phase 1 (this PR):** Approved spec + pure `bigint` math module (`packages/domain/src/menu/cost-pricing.ts`) + unit tests. Exported functions (`planInheritedVariationPrices`, `resolveItemPricing`) are temporarily listed in `docs/production-caller-baseline.txt` until Phase 2 wires `/menu`.
> **Phase 2 (next PR, after migration number reserved):** SQL migration, latest-delivery-cost repo read, manual cost override action, apply flagged prices action, updated `ItemsTab` table, integration & capability-gate tests, smoketest.
> **Risk class:** High for Phase 2 (touches selling prices, money math, and inventory→menu cost linkage).

## 1. Goal

Make `/menu` item pricing faster and clearer with one clean table:
- **Item & variations:** Variations appear indented directly under their main item and **inherit the main item's active price** by default until overridden.
- **Cost:** Shows the latest posted delivery cost (`lastDeliveryCost`) plus an optional manual cost override (`manualCost`).
- **Price setup (cost-based):** Quick markup rule (`+₱` or `+%`) on top of cost, **always rounded UP (`ceil`) to a whole peso (₱1)** using exact `bigint` math in `packages/domain`.
- **Manual price:** Editable at any time (even when cost is `0` or `NULL`). Entering a manual price supersedes the computed price — the computed price is **grayed out** and a one-click **Use computed** action restores it.

## 2. Non-negotiable safety rules

1. **Never silently overwrite live selling prices on delivery.** When a new delivery is posted:
   - `lastDeliveryCost` updates from the posted delivery unit cost.
   - If the item uses `cost_rule` and the new computed price differs from the active live price, the row shows a **"Cost changed — Apply ₱X"** badge.
   - Live POS prices only change when a manager with `canPrice` clicks **Apply** (or **Apply all flagged**).
2. **Never block manual pricing on missing cost.** If effective cost is `0` or `NULL`:
   - Disable the **cost-based price setup** controls (show `"No cost yet"`).
   - Keep **manual price** always enabled.
3. **Whole-peso round UP (`ceil`) in domain math only.**
   - Never use JS floating-point `Math.ceil` on `Number(price)`.
   - Exact `bigint` centavo ceiling (`ceilToPeso`, `computePriceFromCost` in `cost-pricing.ts`).
4. **Explicit price source + audit.** Reuse the existing `fixed` / `fixed_markup` / `percent_markup` pattern from `packages/domain/src/menu/pricing.ts:150-158`, and record every price change with actor and before/after values.
5. **Variations inheriting main price:** Changing a main item's active price updates, in the same save, only the variations that follow it by the rule in section 5, and the window names them (`"Updates N variations: Regular, Party"`).

## 3. Permissions (Phase 2)
- Viewing cost & margin/markup setup, changing `manualCost`, editing `costRule`, or clicking **Apply** requires `canPrice` (server-side `authorize(...)`, never UI-only). Plain `staff` never see item/supplier costs.

## 5. Which sizes copy the main price (DEF-1111, 30 Dec 2026)

As first built, any save of a main item wrote its price to every size without a saved rule, so a size with its own price lost it. The rule now lives in one pure function, `sizeFollowsMain` (`cost-pricing.ts`), used by the save, by Apply, and by the screen (badge, named sizes, starting position of the switch).

1. A size follows the main item only if its saved rule says so (or it has none) **and** it has no counter price yet, or its price equals the main item's price from before the save. A size whose price differs is never overwritten, whatever its saved rule says.
2. A size priced by bundle or by menu hour, or taken off sale, never follows: a main-price change must not replace those prices or put a size back on sale.
3. A save that does not change the main item's live price writes no offer and changes no size. The window sends the filled-in price back as "leave it alone".
4. Saving a size with **Copy main item price** on and the price typed as the main price, or left as filled in, copies the main price. A typed price that differs, or a computed price, is the size's own and is stored with inherit off. "Copies the main price" is never stored beside a different price.
