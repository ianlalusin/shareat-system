// T-778 WO-9b tests for the website shop on v2.
import test from "node:test";
import assert from "node:assert/strict";
import * as esbuild from "esbuild";
import { fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));

async function loadTs(relPath, define = {}) {
  const built = await esbuild.build({
    entryPoints: [path.resolve(here, relPath)],
    bundle: true,
    write: false,
    format: "esm",
    platform: "neutral",
    logLevel: "silent",
    define,
  });
  return import("data:text/javascript;base64," + Buffer.from(built.outputFiles[0].text, "utf8").toString("base64"));
}

const shopData = await loadTs("../src/lib/shop-data.ts");
const siteBranches = await loadTs("../src/lib/site-branches.ts", {
  "import.meta.env": JSON.stringify({ PUBLIC_SITE_API_BASE: "https://order.example.test" }),
});
const eligibility = await loadTs("../src/lib/store-eligibility.ts");
const shopCustomer = await loadTs("../src/scripts/shop-customer.ts");

const LIPA_V1_ID = "L5MExycvUOfQ96Y10FqF";
const LIPA_V2_ID = "11111111-1111-4111-8111-111111111111";
const MALVAR_V1_ID = "epiOh1uLetFaK4wI6XmO";
const DAVAO_V1_ID = "aH3kgLDVjVnW5VtObMEx";

const BRANCHES = [
  { storeId: LIPA_V1_ID, storeCode: "LIPA", name: "SharEat Lipa", address: "San Carlos, Lipa", phone: "0968 231 1015", geo: { lat: 13.9467, lng: 121.1477 } },
  { storeId: MALVAR_V1_ID, storeCode: null, name: "SharEat Malvar", address: "Santiago, Malvar", phone: "0908 759 2365", geo: { lat: 14.0139, lng: 121.1646 } },
  { storeId: DAVAO_V1_ID, storeCode: null, name: "SharEat Davao", address: "Matina, Davao", phone: null, geo: { lat: 7.0489, lng: 125.5666 } },
];

const mkV1 = (id, name, over = {}) => ({
  id,
  name,
  address: "",
  geo: { lat: 13.95, lng: 121.15 },
  deliveryRadiusKm: 5,
  deliveryEnabled: true,
  pickupEnabled: true,
  ...over,
});

const mkV2 = (over = {}) => ({
  storeId: LIPA_V2_ID,
  code: "LIPA",
  name: "Lipa v2",
  openNow: true,
  pickupEnabled: true,
  deliveryEnabled: true,
  deliveryFee: "50.00",
  deliveryRadiusKm: null,
  minOrder: null,
  prepEtaMinutes: 30,
  contactPhone: "09171234567",
  serviceAreaNote: "",
  lat: 13.9467,
  lng: 121.1477,
  ...over,
});

test("isV2StoreId tells UUIDs from v1 ids", () => {
  assert.equal(siteBranches.isV2StoreId(LIPA_V2_ID), true);
  assert.equal(siteBranches.isV2StoreId(LIPA_V1_ID), false);
  assert.equal(siteBranches.isV2StoreId(""), false);
  assert.equal(siteBranches.isV2StoreId(null), false);
});

test("no branch is listed twice, even when a v2 branch is closed", () => {
  const v1 = [mkV1(LIPA_V1_ID, "Lipa v1"), mkV1(MALVAR_V1_ID, "Malvar v1")];
  const openMerged = shopData.mergeBranchLists({ v1Stores: v1, v2Stores: [mkV2({ openNow: true })], v1Failed: false, v2Failed: false, branches: BRANCHES });
  assert.deepEqual(openMerged.stores.map((s) => s.id), [LIPA_V2_ID, MALVAR_V1_ID]);
  assert.equal(openMerged.failed, false);

  // Closed on v2 -> still removed from v1 list (never falls back to v1).
  const closedMerged = shopData.mergeBranchLists({ v1Stores: v1, v2Stores: [mkV2({ openNow: false })], v1Failed: false, v2Failed: false, branches: BRANCHES });
  assert.deepEqual(closedMerged.stores.map((s) => s.id), [MALVAR_V1_ID]);
  assert.equal(closedMerged.failed, false);
});

test("one list down still shows the other; can't-load only when empty and at least one failed", () => {
  const v1 = [mkV1(LIPA_V1_ID, "Lipa v1"), mkV1(MALVAR_V1_ID, "Malvar v1")];

  // v2 down: coded branch (Lipa) is withheld from v1; uncoded Malvar still shows.
  const v2Down = shopData.mergeBranchLists({ v1Stores: v1, v2Stores: [], v1Failed: false, v2Failed: true, branches: BRANCHES });
  assert.deepEqual(v2Down.stores.map((s) => s.id), [MALVAR_V1_ID]);
  assert.equal(v2Down.failed, false);

  // v1 down: v2 Lipa still shows.
  const v1Down = shopData.mergeBranchLists({ v1Stores: [], v2Stores: [mkV2()], v1Failed: true, v2Failed: false, branches: BRANCHES });
  assert.deepEqual(v1Down.stores.map((s) => s.id), [LIPA_V2_ID]);
  assert.equal(v1Down.failed, false);

  // Both empty and failed -> failed = true.
  const bothDown = shopData.mergeBranchLists({ v1Stores: [], v2Stores: [], v1Failed: true, v2Failed: true, branches: BRANCHES });
  assert.equal(bothDown.stores.length, 0);
  assert.equal(bothDown.failed, true);

  // Both empty and healthy -> NOT failed (means nobody is open).
  const noneOpen = shopData.mergeBranchLists({ v1Stores: [], v2Stores: [], v1Failed: false, v2Failed: false, branches: BRANCHES });
  assert.equal(noneOpen.failed, false);
});

test("v2 branch with no delivery limit delivers at any distance; v2 branch without coordinates is not blocked", () => {
  const noRadius = shopData.mapV2StoreToStorefront(mkV2({ deliveryRadiusKm: null, lat: 13.9467, lng: 121.1477 }), BRANCHES);
  const noCoords = shopData.mapV2StoreToStorefront(mkV2({ deliveryRadiusKm: null, lat: null, lng: null }), BRANCHES);
  const manila = { lat: 14.5995, lng: 120.9842 };

  const ranked = eligibility.rankStores([noRadius, noCoords], manila);
  assert.equal(ranked[0].deliverable, true);
  assert.ok(Number.isFinite(ranked[0].distanceKm));
  assert.equal(ranked[1].deliverable, true);
  assert.equal(ranked[1].pickupable, true);
  assert.ok(Number.isNaN(ranked[1].distanceKm));

  // v1 store without radius still keeps delivery OFF.
  const v1NoRadius = mkV1(MALVAR_V1_ID, "Malvar", { deliveryRadiusKm: 0 });
  assert.equal(eligibility.rankStores([v1NoRadius], manila)[0].deliverable, false);
});

test("convertV2MenuToCatalog keeps variantId on single-size items, binds choices to variant, marks sold-out, and appends photoVersion", () => {
  const menu = {
    ok: true,
    open: true,
    storeId: LIPA_V2_ID,
    storeCode: "LIPA",
    storeName: "Lipa",
    categories: [
      {
        id: "cat-1",
        name: "Bento",
        items: [
          {
            id: "item-1",
            name: "Single Dish",
            description: "Desc",
            categoryId: "cat-1",
            soldOut: false,
            photoVersion: "1700000000000",
            variants: [
              {
                id: "var-only",
                label: null,
                isDefault: true,
                price: "199.50",
                soldOut: false,
                optionGroups: [{ id: "g1", name: "Dip", mode: "single", min: 1, max: 1, values: [{ id: "o1", name: "Cheese", priceDelta: "15.25" }] }],
              },
            ],
          },
          {
            id: "item-2",
            name: "Multi Dish",
            description: null,
            categoryId: "cat-1",
            soldOut: false,
            photoVersion: null,
            variants: [
              { id: "var-s", label: "Small", isDefault: true, price: "150.00", soldOut: true, optionGroups: [] },
              {
                id: "var-l",
                label: "Large",
                isDefault: false,
                price: "250.00",
                soldOut: false,
                optionGroups: [{ id: "g2", name: "Extra", mode: "multi", min: 0, max: 2, values: [{ id: "o2", name: "Egg", priceDelta: "20.00" }] }],
              },
            ],
          },
        ],
      },
    ],
    items: [],
    config: { pickupEnabled: true, deliveryEnabled: true, deliveryFee: "50.00", deliveryRadiusKm: null, minOrder: null, prepEtaMinutes: 30, contactPhone: null, serviceAreaNote: "", walletEnabled: false },
  };

  const cats = shopData.convertV2MenuToCatalog(menu, "https://order.example.test");
  assert.equal(cats.length, 1);
  const [single, multi] = cats[0].items;
  assert.equal(single.variantId, "var-only");
  assert.equal(single.imageUrl, "https://order.example.test/api/site/menu-photo?store=LIPA&item=item-1&v=1700000000000");
  assert.equal(single.optionGroups[0].values[0].priceDeltaText, "15.25");

  assert.equal(multi.kind, "group");
  assert.equal(multi.soldOut, false);
  assert.equal(multi.variants[0].variantId, "var-s");
  assert.equal(multi.variants[0].soldOut, true);
  assert.equal(multi.variants[0].optionGroups.length, 0);
  assert.equal(multi.variants[1].variantId, "var-l");
  assert.equal(multi.variants[1].optionGroups.length, 1);
});

test("isCrossBackendStale refuses a v1 branch that moved to v2, a v1 cart on v2, and the reverse", () => {
  // v1 Lipa selected, now v2 lists Lipa -> stale.
  assert.equal(
    shopData.isCrossBackendStale({
      selectedStoreId: LIPA_V1_ID, storedBackend: "v1", cartBackend: "v1", cartHasItems: true, cartStoreId: LIPA_V1_ID,
      v2Stores: [mkV2()], v2Failed: false, branches: BRANCHES,
    }),
    true,
  );
  // v1 cart with v2 store selected -> stale.
  assert.equal(
    shopData.isCrossBackendStale({
      selectedStoreId: LIPA_V2_ID, storedBackend: "v2", cartBackend: "v1", cartHasItems: true, cartStoreId: LIPA_V1_ID,
      v2Stores: [mkV2()], v2Failed: false, branches: BRANCHES,
    }),
    true,
  );
  // v2 store selected, v2 list succeeds without it -> stale.
  assert.equal(
    shopData.isCrossBackendStale({
      selectedStoreId: LIPA_V2_ID, storedBackend: "v2", cartBackend: "v2", cartHasItems: true, cartStoreId: LIPA_V2_ID,
      v2Stores: [], v2Failed: false, branches: BRANCHES,
    }),
    true,
  );
  // Matching v2 store and v2 cart -> valid.
  assert.equal(
    shopData.isCrossBackendStale({
      selectedStoreId: LIPA_V2_ID, storedBackend: "v2", cartBackend: "v2", cartHasItems: true, cartStoreId: LIPA_V2_ID,
      v2Stores: [mkV2()], v2Failed: false, branches: BRANCHES,
    }),
    false,
  );
});

test("centavo addition avoids floating-point drift and formats two decimals", () => {
  const items = [
    { productId: "p1", variantId: "v1", unitPrice: 0.1, unitPriceText: "0.10", qty: 1, modifiers: [{ valueId: "o1", priceDelta: 0.2, priceDeltaText: "0.20" }] },
    { productId: "p2", variantId: "v2", unitPrice: 199.95, unitPriceText: "199.95", qty: 2, modifiers: [] },
  ];
  const totalCents = shopData.cartTotalCentavos(items, "50.00");
  assert.equal(totalCents, 45020n);
  assert.equal(shopData.formatCentavosPlain(totalCents), "450.20");
  assert.equal(shopData.formatPesoCentavos(totalCents), "₱450.20");
});

test("buildV2OrderPayload matches the v2 order route shape", () => {
  const payload = shopData.buildV2OrderPayload({
    storeCode: "LIPA",
    checkoutToken: "tok",
    name: "Test",
    phone: "",
    email: "",
    fulfilment: "delivery",
    address: "123 St",
    addressNotes: "Gate",
    notes: "No spice",
    geoLat: 13.94,
    geoLng: 121.14,
    payMethod: "cod",
    items: [{ productId: "m1", variantId: "v1", unitPrice: 215, unitPriceText: "215.00", qty: 2, modifiers: [{ valueId: "o1", priceDelta: 15, priceDeltaText: "15.00" }] }],
    totalCentavos: 51000n,
  });
  assert.deepEqual(payload, {
    store: "LIPA",
    checkoutToken: "tok",
    name: "Test",
    phone: "",
    email: "",
    fulfilment: "delivery",
    address: "123 St",
    addressNotes: "Gate",
    notes: "No spice",
    geoLat: 13.94,
    geoLng: 121.14,
    payMethod: "cod",
    lines: [{ menuItemId: "m1", variantId: "v1", quantity: 2, optionValueIds: ["o1"] }],
    total: "510.00",
  });
});

test("normalizeOrderStatus maps v2 awaiting_payment and placed", () => {
  assert.equal(shopData.normalizeOrderStatus("awaiting_payment", true), "pending_payment");
  assert.equal(shopData.normalizeOrderStatus("placed", true), "pending");
  assert.equal(shopData.normalizeOrderStatus("accepted", true), "accepted");
  assert.equal(shopData.normalizeOrderStatus("awaiting_payment", false), "awaiting_payment");
});

test("QR URL keeper does not swap within 100s, swaps after >100s or on failure", () => {
  let now = 1_000_000;
  const keeper = shopData.createQrUrlKeeper(100_000, () => now);
  assert.equal(keeper.pick("https://files/qr-1"), "https://files/qr-1");
  // Every 6 seconds for 96 seconds -> stays on qr-1!
  for (let i = 0; i < 16; i++) {
    now += 6_000;
    assert.equal(keeper.pick(`https://files/qr-poll-${i}`), "https://files/qr-1");
  }
  // Crosses 100s -> swaps to the fresh URL.
  now += 5_000;
  assert.equal(keeper.pick("https://files/qr-fresh"), "https://files/qr-fresh");
  // Failure forces immediate swap.
  assert.equal(keeper.markFailed("https://files/qr-retry"), "https://files/qr-retry");
  // Null clears.
  assert.equal(keeper.pick(null), null);
});

test("customer sessions keep separate v1 and v2 localStorage keys", () => {
  const map = new Map();
  globalThis.localStorage = {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
  const futureExp = Date.now() + 60 * 60 * 1000;
  const tok = (label) => Buffer.from(JSON.stringify({ exp: futureExp, label })).toString("base64url") + ".sig";

  assert.equal(shopCustomer.CUSTOMER_KEY, "shareat_customer_v1");
  assert.equal(shopCustomer.CUSTOMER_KEY_V2, "shareat_customer_v2");

  shopCustomer.saveCustomerSession(tok("v1"), "One", "+639171111111", "v1");
  shopCustomer.saveCustomerSession(tok("v2"), "Two", "+639172222222", "v2");

  assert.equal(shopCustomer.getCustomerSession("v1").name, "One");
  assert.equal(shopCustomer.getCustomerSession("v2").name, "Two");

  shopCustomer.clearCustomerSession("v1");
  assert.equal(shopCustomer.getCustomerSession("v1"), null);
  assert.equal(shopCustomer.getCustomerSession("v2").name, "Two");
});

test("safeJsonForScript prevents script tag breakout", () => {
  const out = siteBranches.safeJsonForScript([{ name: "</script><img onerror=1>" }]);
  assert.equal(out.includes("</script>"), false);
  assert.equal(out.includes("\\u003c/script>"), true);
});
