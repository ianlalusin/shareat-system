// Menu + prices. The structure and wording live here; the numbers below are the
// POS package snapshot of 2026-10 and act as the fallback. At build time
// scripts/fetch-store-packages.mjs refreshes src/data/.generated/store-packages.json
// from the POS and live-prices.ts lays those prices over this snapshot, so the page
// matches what the counter charges. Lunch/dinner are the two menu schedules the POS runs.
import { applyLivePrices, type PriceFeed } from "../lib/live-prices";

export interface PriceRow {
  name: string;
  meats: string;
  lunch: number | null;
  dinner: number | null;
  note?: string;
}

export interface Bundle {
  name: string;
  price: number;
  cap: number;
  extra: number | null;
  includes: string;
  slug: string;
}

export interface BranchMenu {
  slug: string;
  rows: PriceRow[];
  bundles: Bundle[];
}

const SNAPSHOT_MENUS: BranchMenu[] = [
  {
    slug: "lipa",
    rows: [
      { name: "Starter Grill Duo", meats: "Regular pork, chicken", lunch: 298, dinner: 298 },
      { name: "Triple Feast", meats: "Regular pork, chicken, beef", lunch: 388, dinner: 388 },
      { name: "Seafood Cruise", meats: "Pork, chicken, beef, seafood", lunch: 398, dinner: 398 },
      { name: "Enoki Party", meats: "Pork, chicken, beef, enoki rolls", lunch: 398, dinner: 398 },
      {
        name: "Unlimited Premium Feast",
        meats: "Premium short plate beef, premium pork, chicken, seafood, enoki rolls",
        lunch: 450,
        dinner: 450,
      },
    ],
    bundles: [
      {
        name: "Barkada Bundle",
        price: 1998,
        cap: 5,
        extra: 398,
        includes: "Unli grill for 5, with a free 1.5L Coke and 1 Kimbap",
        slug: "lipa",
      },
      {
        name: "Squad Bundle",
        price: 3998,
        cap: 10,
        extra: 398,
        includes: "Unli grill for 10, with three free 1.5L Cokes and 2 Kimbap",
        slug: "lipa",
      },
    ],
  },
  {
    slug: "malvar",
    rows: [
      { name: "Starter Grill Duo", meats: "Regular pork, chicken", lunch: 298, dinner: 298 },
      { name: "Triple Feast", meats: "Regular pork, chicken, beef", lunch: 388, dinner: 388 },
      { name: "Seafood Cruise", meats: "Pork, chicken, beef, seafood", lunch: 398, dinner: 398 },
      { name: "Enoki Party", meats: "Pork, chicken, beef, enoki rolls", lunch: 398, dinner: 398 },
      {
        name: "Unlimited Premium Feast",
        meats: "Premium short plate beef, premium pork, chicken, seafood, enoki rolls",
        lunch: 450,
        dinner: 450,
      },
    ],
    bundles: [
      {
        name: "Barkada Bundle",
        price: 1998,
        cap: 5,
        extra: 398,
        includes: "Unli grill for 5, with a free 1.5L Coke and 1 Kimbap",
        slug: "malvar",
      },
      {
        name: "Squad Bundle",
        price: 3998,
        cap: 10,
        extra: 398,
        includes: "Unli grill for 10, with three free 1.5L Cokes and 2 Kimbap",
        slug: "malvar",
      },
      {
        name: "VIP Room",
        price: 1999,
        cap: 5,
        extra: 450,
        includes: "The VIP karaoke room for the first 5 guests, with unli pork, chicken and beef",
        slug: "malvar",
      },
      {
        name: "VIP Room 2",
        price: 2999,
        cap: 5,
        extra: 450,
        includes: "The VIP karaoke room for the first 5 guests, with unli pork, chicken, beef, seafood and enoki rolls",
        slug: "malvar",
      },
      {
        name: "VIP Party",
        price: 3699,
        cap: 5,
        extra: 499,
        includes: "The VIP karaoke room for the first 5 guests, with unli premium pork, beef short plate, chicken, seafood and pork and beef enoki rolls",
        slug: "malvar",
      },
    ],
  },
  {
    slug: "padre-garcia",
    rows: [
      { name: "Starter Grill Duo", meats: "Regular pork, chicken", lunch: 298, dinner: 298 },
      { name: "Triple Feast", meats: "Regular pork, chicken, beef", lunch: 388, dinner: 388 },
      { name: "Seafood Cruise", meats: "Pork, chicken, beef, seafood", lunch: 398, dinner: 398 },
      { name: "Enoki Party", meats: "Pork, chicken, beef, enoki rolls", lunch: 398, dinner: 398 },
      {
        name: "Unlimited Premium Feast",
        meats: "Premium short plate beef, premium pork, chicken, seafood, enoki rolls",
        lunch: 450,
        dinner: 450,
      },
    ],
    bundles: [],
  },
  {
    slug: "davao",
    rows: [
      {
        name: "Pork Premium",
        meats: "Pork",
        lunch: 258,
        dinner: null,
        note: "Lunch only",
      },
      { name: "Pork & Chicken", meats: "Pork, chicken", lunch: 368, dinner: 368 },
      { name: "Pork & Beef", meats: "Pork, beef", lunch: 368, dinner: 368 },
      { name: "Chicken & Beef", meats: "Chicken, beef", lunch: 368, dinner: 368 },
      { name: "Triple Feast", meats: "Pork, beef, chicken", lunch: 468, dinner: 468 },
      { name: "Seafood Cruise", meats: "Pork, beef, chicken, seafood", lunch: 488, dinner: 488 },
    ],
    bundles: [],
  },
];

const feedModules = import.meta.glob<PriceFeed>("./.generated/store-packages.json", {
  eager: true,
  import: "default",
});
export const MENUS: BranchMenu[] = applyLivePrices(SNAPSHOT_MENUS, Object.values(feedModules)[0]);

export const menuFor = (slug: string) => MENUS.find((m) => m.slug === slug);

export const fromPrice = (slug: string): number | null => {
  const menu = menuFor(slug);
  if (!menu) return null;
  const prices = menu.rows.flatMap((r) => [r.lunch, r.dinner]).filter((p): p is number => p !== null);
  return prices.length ? Math.min(...prices) : null;
};

// Lowest and highest per-head unli price across every branch, lunch and dinner.
export const unliRange = (): { min: number; max: number } | null => {
  const prices = MENUS.flatMap((m) => m.rows.flatMap((r) => [r.lunch, r.dinner])).filter((p): p is number => p !== null);
  return prices.length ? { min: Math.min(...prices), max: Math.max(...prices) } : null;
};

export const allBundles = (): Bundle[] => MENUS.flatMap((m) => m.bundles);

export const bundleNamed = (name: string): Bundle | undefined =>
  allBundles().find((b) => b.name === name);

// ---------------------------------------------------------------- take-out

export interface TakeoutSet {
  name: string;
  price: number;
  pax: string;
  badge?: string;
  contents: string[];
}

export const TAKEOUT_SETS: TakeoutSet[] = [
  {
    name: "Set One",
    price: 1111,
    pax: "3 – 4 pax",
    contents: [
      "250g pork plain · 150g pork flavored · 100g pork with enoki",
      "250g beef plain · 150g beef flavored · 100g beef with enoki",
      "150g lettuce · 100g fishcake · 100g tteokbokki · 200g kimchi",
      "3 more side dishes · Jin Ramen · cheese",
    ],
  },
  {
    name: "Set Two",
    price: 2222,
    pax: "5 – 7 pax",
    contents: [
      "400g pork plain · 250g flavored · 150g with enoki",
      "350g beef plain · 250g flavored · 150g with enoki",
      "150g + 150g chicken (plain and flavored)",
      "200g lettuce · 250g fishcake · 250g tteokbokki · 200g kimchi",
      "5 more side dishes · Jin Ramen · 2 cheese",
    ],
  },
  {
    name: "Set Three",
    price: 3333,
    pax: "8 – 12 pax",
    badge: "Pinakamabili",
    contents: [
      "800g pork plain · 400g flavored · 300g with enoki",
      "500g beef plain · 400g flavored · 250g with enoki",
      "250g + 200g chicken (plain and flavored)",
      "600g lettuce · 250g fishcake · 250g tteokbokki · 500g kimchi",
      "6 more side dishes · 2 Jin Ramen · 2 cheese · 1.5L Coke",
    ],
  },
  {
    name: "Set Four",
    price: 4444,
    pax: "14 – 19 pax",
    contents: [
      "1000g pork plain · 500g flavored · 300g with enoki",
      "500g beef plain · 500g flavored · 250g with enoki",
      "500g + 400g chicken (plain and flavored)",
      "1000g lettuce · 250g fishcake · 250g tteokbokki · 500g kimchi",
      "6 more side dishes · 2 Jin Ramen · 2 cheese · 2 × 1.5L Coke",
    ],
  },
  {
    name: "Set Five",
    price: 5555,
    pax: "20 – 25 pax",
    badge: "Sharelebration size",
    contents: [
      "1500g pork plain · 800g flavored · 300g with enoki",
      "1000g beef plain · 800g flavored · 300g with enoki",
      "1000g + 500g chicken (plain and flavored)",
      "1500g lettuce · 250g fishcake · 250g tteokbokki · 1000g kimchi",
      "6 more side dishes · 3 Jin Ramen · 3 cheese · 3 × 1.5L Coke",
    ],
  },
];

// --------------------------------------------------------------- inclusions

export const INCLUDED = [
  {
    title: "Meat without a limit",
    body: "Pork, beef, chicken or seafood, depending on the set you pick. There is no limit to it while you're eating.",
  },
  {
    title: "Sides in the buffet",
    body: "Kimchi, fishcake, tteokbokki and the rest of the sides are on the buffet table. Help yourself any time.",
  },
  {
    title: "Dips and drinks in the buffet",
    body: "SharEat's dips are our own recipes, and the drinks sit right beside them on the buffet table.",
  },
  {
    title: "Rice, lettuce and cheese dip",
    body: "All three are unli here, not charged per order. Some places skip the cheese dip or bill the rice.",
  },
];

export const UNLI_STEPS = [
  {
    title: "Pick a set",
    body: "Everyone at the table gets their own set, and you don't all have to order the same one.",
  },
  {
    title: "Grill in the middle",
    body: "Every table has its own tabletop grill. Lay the meat on, wait for the sizzle, and flip once it browns.",
  },
  {
    title: "The buffet is yours",
    body: "Sides, dips and drinks are on the buffet table, so you can go back for more whenever you want. Rice, lettuce and cheese dip are part of the deal too.",
  },
];
