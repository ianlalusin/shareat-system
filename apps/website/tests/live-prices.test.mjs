import test from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./helpers/load-ts.mjs";

const { applyLivePrices } = await loadTs("src/lib/live-prices.ts");
const { MENUS } = await loadTs("src/data/menu.ts");

const feed = {
  lipa: {
    schedules: [
      { id: "L", name: "Lunch" },
      { id: "D", name: "Dinner" },
    ],
    packages: [
      { packageName: "LT-Seafood Cruise", pricePerHead: 400, menuScheduleId: "L" },
      { packageName: "DT-Seafood Cruise", pricePerHead: 450, menuScheduleId: "D" },
      { packageName: "DT_Enoki Party", pricePerHead: 410, menuScheduleId: "D" },
      { packageName: "Barkada Bundle", isBundle: true, bundlePrice: 2100, bundleMaxCap: 6, bundleExtraHeadPrice: 420 },
      { packageName: "Squad Bundle", isBundle: true, bundlePrice: 4200, isEnabled: false },
    ],
  },
  malvar: {
    schedules: [],
    packages: [{ packageName: "VIP PARTY", isBundle: true, bundlePrice: 6100, bundleMaxCap: 10, bundleExtraHeadPrice: 500 }],
  },
};

const lipa = (menus) => menus.find((m) => m.slug === "lipa");

test("POS prices replace the snapshot for matching lunch/dinner sets and bundles", () => {
  const out = applyLivePrices(MENUS, feed);
  const seafood = lipa(out).rows.find((r) => r.name === "Seafood Cruise");
  assert.equal(seafood.lunch, 400);
  assert.equal(seafood.dinner, 450);
  assert.equal(lipa(out).rows.find((r) => r.name === "Enoki Party").dinner, 410);
  const barkada = lipa(out).bundles.find((b) => b.name === "Barkada Bundle");
  assert.deepEqual([barkada.price, barkada.cap, barkada.extra], [2100, 6, 420]);
  const vip = out.find((m) => m.slug === "malvar").bundles.find((b) => b.name === "VIP Party");
  assert.equal(vip.price, 6100);
});

test("anything the feed does not cover keeps the snapshot price", () => {
  const out = applyLivePrices(MENUS, feed);
  assert.equal(lipa(out).rows.find((r) => r.name === "Triple Feast").lunch, 388);
  assert.equal(lipa(out).bundles.find((b) => b.name === "Squad Bundle").price, 3998, "disabled package is ignored");
  assert.equal(out.find((m) => m.slug === "davao").rows.find((r) => r.name === "Pork Premium").dinner, null);
});

test("no feed means the snapshot is returned untouched", () => {
  assert.equal(applyLivePrices(MENUS, undefined), MENUS);
});

test("the committed snapshot matches the last POS pull for every set it can match", async () => {
  const fs = await import("node:fs");
  const generated = new URL("../src/data/.generated/store-packages.json", import.meta.url);
  if (!fs.existsSync(generated)) return; // generated at build time; absent on a fresh clone
  const real = JSON.parse(fs.readFileSync(generated, "utf8"));
  const merged = applyLivePrices(MENUS, real);
  assert.deepEqual(merged, MENUS, "menu.ts snapshot has drifted from the POS: update SNAPSHOT_MENUS");
});
