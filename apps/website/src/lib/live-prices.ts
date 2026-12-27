// Lays the POS price feed (src/data/.generated/store-packages.json, written by
// scripts/fetch-site-packages.mjs on every build) over the hand-written menu in
// src/data/menu.ts. The menu keeps the structure and copy; the till system owns the numbers.
// If the feed is missing or a package can't be matched, the snapshot price stays,
// so a build without the price address still ships a complete page.
import type { BranchMenu } from "../data/menu";

export interface FeedPackage {
  packageName: string;
  pricePerHead?: number | null;
  isBundle?: boolean;
  bundlePrice?: number | null;
  bundleMaxCap?: number | null;
  bundleExtraHeadPrice?: number | null;
  isEnabled?: boolean;
  menuScheduleId?: string | null;
}
export interface FeedSchedule {
  id: string;
  name: string;
  isActive?: boolean;
  isArchived?: boolean;
}
export type PriceFeed = Record<string, { packages?: FeedPackage[]; schedules?: FeedSchedule[] }>;

const norm = (name: string) =>
  name
    .replace(/^(LT|DT)[-_]\s*/i, "")
    .toLowerCase()
    .replace(/\band\b/g, "&")
    .replace(/\broom\b/g, "")
    .replace(/\s+/g, " ")
    .trim();

const usable = (n: number | null | undefined): n is number =>
  typeof n === "number" && Number.isFinite(n) && n > 0;

export function applyLivePrices(menus: BranchMenu[], feed: PriceFeed | undefined): BranchMenu[] {
  if (!feed) return menus;
  return menus.map((menu) => {
    const store = feed[menu.slug];
    if (!store?.packages?.length) return menu;
    const scheduleName = new Map((store.schedules ?? []).map((s) => [s.id, s.name.toLowerCase()]));
    const enabled = store.packages.filter((p) => p.isEnabled !== false);

    const rows = menu.rows.map((row) => {
      const want = norm(row.name);
      let { lunch, dinner } = row;
      for (const pkg of enabled) {
        if (pkg.isBundle || norm(pkg.packageName) !== want || !usable(pkg.pricePerHead)) continue;
        const when = pkg.menuScheduleId ? scheduleName.get(pkg.menuScheduleId) : undefined;
        if (when === "lunch" && lunch !== null) lunch = pkg.pricePerHead;
        if (when === "dinner" && dinner !== null) dinner = pkg.pricePerHead;
        // Unscheduled (all-day) package, like Davao's Pork Premium: it sets the lunch price
        // only if the menu already treats it as lunch-only, otherwise both.
        if (when === undefined) {
          if (lunch !== null) lunch = pkg.pricePerHead;
          if (dinner !== null) dinner = pkg.pricePerHead;
        }
      }
      return { ...row, lunch, dinner };
    });

    const bundles = menu.bundles.map((bundle) => {
      const want = norm(bundle.name);
      const pkg = enabled.find((p) => p.isBundle && norm(p.packageName) === want && usable(p.bundlePrice));
      if (!pkg) return bundle;
      return {
        ...bundle,
        price: pkg.bundlePrice as number,
        cap: usable(pkg.bundleMaxCap) ? pkg.bundleMaxCap : bundle.cap,
        extra: usable(pkg.bundleExtraHeadPrice) ? pkg.bundleExtraHeadPrice : bundle.extra,
      };
    });

    return { ...menu, rows, bundles };
  });
}
