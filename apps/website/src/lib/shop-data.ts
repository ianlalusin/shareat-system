// Pure converters, centavo totals, status maps, cross-backend guards, and QR URL stabilizer (T-778 WO-9b).
import { findBranchByCode, isV2StoreId, normalizeCode, type SiteBranchInfo } from "./site-branches";
import type { StorefrontStore } from "./store-eligibility";

export type V2StoreRow = {
  storeId: string;
  code: string;
  name: string;
  openNow: boolean;
  pickupEnabled: boolean;
  deliveryEnabled: boolean;
  deliveryFee: string | null;
  deliveryRadiusKm: string | null;
  minOrder: string | null;
  prepEtaMinutes: number;
  contactPhone: string | null;
  serviceAreaNote: string;
  lat: number | null;
  lng: number | null;
};

export type V2OptionValue = { id: string; name: string; priceDelta: string };
export type V2OptionGroup = {
  id: string;
  name: string;
  mode: "single" | "multi";
  min: number;
  max: number;
  values: V2OptionValue[];
};
export type V2Variant = {
  id: string;
  label: string | null;
  isDefault: boolean;
  price: string;
  soldOut: boolean;
  optionGroups: V2OptionGroup[];
};
export type V2Item = {
  id: string;
  name: string;
  description: string | null;
  categoryId: string;
  soldOut: boolean;
  photoVersion: string | null;
  variants: V2Variant[];
};
export type V2Category = { id: string; name: string; items: V2Item[] };
export type V2ShopMenu = {
  ok: true;
  open: boolean;
  storeId: string;
  storeCode: string;
  storeName: string;
  categories: V2Category[];
  items: V2Item[];
  config: {
    pickupEnabled: boolean;
    deliveryEnabled: boolean;
    deliveryFee: string | null;
    deliveryRadiusKm: string | null;
    minOrder: string | null;
    prepEtaMinutes: number;
    contactPhone: string | null;
    serviceAreaNote: string;
    walletEnabled: boolean;
  };
};

// Catalog UI shape (shared between v1 and v2).
export type ShopModValue = { id: string; name: string; priceDelta: number; priceDeltaText?: string };
export type ShopOptionGroup = {
  id: string;
  name: string;
  selectionMode: "single" | "multi";
  required: boolean;
  minSelections?: number;
  maxSelections?: number;
  values: ShopModValue[];
};
export type ShopVariant = {
  productId: string;
  variantId?: string;
  variantLabel: string;
  displayName: string;
  price: number;
  priceText?: string;
  imageUrl: string | null;
  soldOut?: boolean;
  optionGroups?: ShopOptionGroup[];
};
export type ShopItem = {
  productId: string;
  variantId?: string | null;
  name: string;
  displayName: string;
  description?: string;
  subCategory: string;
  imageUrl: string | null;
  kind: "single" | "group";
  price: number;
  priceText?: string;
  soldOut?: boolean;
  variants?: ShopVariant[];
  optionGroups?: ShopOptionGroup[];
};
export type ShopCategory = { name: string; items: ShopItem[] };

// ---- Money in integer centavos (never floats) ----

export function toCentavos(value: string | number | null | undefined): bigint {
  if (value === null || value === undefined || value === "") return 0n;
  const text = typeof value === "number" ? value.toFixed(2) : String(value).trim();
  const match = /^(-?)(\d+)(?:\.(\d{1,2})\d*)?$/.exec(text);
  if (!match) return 0n;
  const sign = match[1] === "-" ? -1n : 1n;
  const whole = BigInt(match[2]!);
  const frac = BigInt((match[3] ?? "").padEnd(2, "0"));
  return sign * (whole * 100n + frac);
}

export function formatCentavosPlain(centavos: bigint): string {
  const neg = centavos < 0n;
  const abs = neg ? -centavos : centavos;
  const whole = abs / 100n;
  const frac = String(abs % 100n).padStart(2, "0");
  return `${neg ? "-" : ""}${whole}.${frac}`;
}

export function formatPesoCentavos(centavos: bigint): string {
  const neg = centavos < 0n;
  const abs = neg ? -centavos : centavos;
  const whole = (abs / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const frac = String(abs % 100n).padStart(2, "0");
  return `${neg ? "-" : ""}₱${whole}.${frac}`;
}

export type CartLikeItem = {
  productId: string;
  variantId: string | null;
  unitPrice: number;
  unitPriceText?: string;
  qty: number;
  modifiers: { valueId: string; priceDelta: number; priceDeltaText?: string }[];
};

export function cartSubtotalCentavos(items: readonly CartLikeItem[]): bigint {
  let total = 0n;
  for (const it of items) {
    let unit = toCentavos(it.unitPriceText ?? it.unitPrice);
    for (const m of it.modifiers) unit += toCentavos(m.priceDeltaText ?? m.priceDelta);
    total += unit * BigInt(Math.max(0, Math.trunc(it.qty)));
  }
  return total;
}

export function cartTotalCentavos(items: readonly CartLikeItem[], deliveryFee: string | number | null | undefined): bigint {
  return cartSubtotalCentavos(items) + toCentavos(deliveryFee);
}

// ---- Branch list mapping & merging ----

export function mapV2StoreToStorefront(s: V2StoreRow, branches: readonly SiteBranchInfo[]): StorefrontStore {
  const branch = findBranchByCode(branches, s.code);
  const hasCoords = typeof s.lat === "number" && Number.isFinite(s.lat) && typeof s.lng === "number" && Number.isFinite(s.lng);
  const hasRadius = s.deliveryRadiusKm !== null && s.deliveryRadiusKm !== undefined && String(s.deliveryRadiusKm).trim() !== "";
  const radiusNum = hasRadius ? Number(s.deliveryRadiusKm) : undefined;
  return {
    id: s.storeId,
    name: branch?.name || s.name,
    address: branch?.address || "",
    geo: hasCoords ? { lat: s.lat!, lng: s.lng! } : null,
    deliveryRadiusKm: radiusNum !== undefined && Number.isFinite(radiusNum) ? radiusNum : undefined,
    deliveryEnabled: s.deliveryEnabled === true,
    pickupEnabled: s.pickupEnabled === true,
    unlimitedDeliveryRadius: s.deliveryEnabled === true && !hasRadius,
    backend: "v2",
    storeCode: s.code,
  };
}

export function mergeBranchLists(opts: {
  v1Stores: readonly StorefrontStore[];
  v2Stores: readonly V2StoreRow[];
  v1Failed: boolean;
  v2Failed: boolean;
  branches: readonly SiteBranchInfo[];
}): { stores: StorefrontStore[]; failed: boolean } {
  const { v1Stores, v2Stores, v1Failed, v2Failed, branches } = opts;

  // Track every v1 id that v2 owns (even if that v2 branch is currently closed!).
  const v2ListedV1Ids = new Set<string>();
  const v2ListedCodes = new Set<string>();
  for (const s of v2Stores) {
    v2ListedCodes.add(normalizeCode(s.code));
    const branch = findBranchByCode(branches, s.code);
    if (branch?.storeId) v2ListedV1Ids.add(branch.storeId);
  }

  // If the v2 list failed, hide any v1 branch that has a storeCode so it never silently falls back to v1.
  const codedV1Ids = new Set<string>();
  if (v2Failed) {
    for (const b of branches) {
      if (b.storeId && normalizeCode(b.storeCode) !== "") codedV1Ids.add(b.storeId);
    }
  }

  const openV2 = v2Stores.filter((s) => s.openNow === true).map((s) => mapV2StoreToStorefront(s, branches));
  const keptV1 = v1Stores.filter((s) => {
    if (v2ListedV1Ids.has(s.id)) return false;
    if (v2Failed && codedV1Ids.has(s.id)) return false;
    return true;
  });

  const stores = [...openV2, ...keptV1];
  const failed = stores.length === 0 && (v1Failed || v2Failed);
  return { stores, failed };
}

/** True when a saved selection or cart belongs to the other backend (or a branch that switched). */
export function isCrossBackendStale(opts: {
  selectedStoreId: string | null;
  storedBackend: "v1" | "v2" | null;
  cartBackend: "v1" | "v2" | null;
  cartHasItems: boolean;
  cartStoreId: string | null;
  v2Stores: readonly V2StoreRow[];
  v2Failed: boolean;
  branches: readonly SiteBranchInfo[];
}): boolean {
  const { selectedStoreId, storedBackend, cartBackend, cartHasItems, cartStoreId, v2Stores, v2Failed, branches } = opts;
  if (!selectedStoreId) return false;

  const isUuid = isV2StoreId(selectedStoreId);
  const effectiveBackend: "v1" | "v2" = isUuid ? "v2" : "v1";

  // Saved backend tag disagrees with the id shape.
  if (storedBackend && storedBackend !== effectiveBackend) return true;

  // Cart belongs to the other backend or another store id.
  if (cartHasItems) {
    const resolvedCartBackend = cartBackend ?? (cartStoreId && isV2StoreId(cartStoreId) ? "v2" : "v1");
    if (resolvedCartBackend !== effectiveBackend) return true;
    if (cartStoreId && cartStoreId !== selectedStoreId) return true;
  }

  if (!v2Failed) {
    if (!isUuid) {
      // A v1 choice for a branch that v2 now lists (open or closed).
      const movedToV2 = v2Stores.some((s) => {
        const b = findBranchByCode(branches, s.code);
        return b?.storeId === selectedStoreId;
      });
      if (movedToV2) return true;
    } else {
      // A v2 choice that v2 no longer lists.
      if (!v2Stores.some((s) => s.storeId === selectedStoreId)) return true;
    }
  } else if (!isUuid) {
    // v2 list failed: a v1 choice for a coded branch must not be used until v2 answers.
    const branch = branches.find((b) => b.storeId === selectedStoreId);
    if (branch && normalizeCode(branch.storeCode) !== "") return true;
  }

  return false;
}

// ---- Menu converter ----

function mapGroups(groups: readonly V2OptionGroup[]): ShopOptionGroup[] {
  return groups.map((g) => ({
    id: g.id,
    name: g.name,
    selectionMode: g.mode,
    required: g.min > 0,
    minSelections: g.min,
    maxSelections: g.max,
    values: g.values.map((v) => ({
      id: v.id,
      name: v.name,
      priceDelta: Number(v.priceDelta) || 0,
      priceDeltaText: v.priceDelta,
    })),
  }));
}

export function menuPhotoUrl(apiBase: string, storeCode: string, itemId: string, photoVersion: string | null): string | null {
  if (!photoVersion) return null;
  const base = apiBase.trim().replace(/\/+$/, "");
  return `${base}/api/site/menu-photo?store=${encodeURIComponent(storeCode)}&item=${encodeURIComponent(itemId)}&v=${encodeURIComponent(photoVersion)}`;
}

export function convertV2MenuToCatalog(menu: V2ShopMenu, apiBase: string): ShopCategory[] {
  const out: ShopCategory[] = [];
  for (const cat of menu.categories) {
    const items: ShopItem[] = [];
    for (const item of cat.items) {
      if (!item.variants || item.variants.length === 0) continue;
      const imageUrl = menuPhotoUrl(apiBase, menu.storeCode, item.id, item.photoVersion);
      if (item.variants.length === 1) {
        const v0 = item.variants[0]!;
        const variantLabel = v0.label?.trim() || "";
        items.push({
          productId: item.id,
          variantId: v0.id,
          name: item.name,
          displayName: variantLabel ? `${item.name} (${variantLabel})` : item.name,
          description: item.description ?? undefined,
          subCategory: cat.name,
          imageUrl,
          kind: "single",
          price: Number(v0.price) || 0,
          priceText: v0.price,
          soldOut: item.soldOut || v0.soldOut,
          variants: [],
          optionGroups: mapGroups(v0.optionGroups),
        });
      } else {
        const variants: ShopVariant[] = item.variants.map((v) => {
          const label = v.label?.trim() || "Regular";
          return {
            productId: item.id,
            variantId: v.id,
            variantLabel: label,
            displayName: v.label?.trim() ? `${item.name} (${v.label.trim()})` : item.name,
            price: Number(v.price) || 0,
            priceText: v.price,
            imageUrl,
            soldOut: item.soldOut || v.soldOut,
            optionGroups: mapGroups(v.optionGroups),
          };
        });
        const minVar = variants.reduce((best, v) => (toCentavos(v.priceText ?? v.price) < toCentavos(best.priceText ?? best.price) ? v : best), variants[0]!);
        items.push({
          productId: item.id,
          variantId: null,
          name: item.name,
          displayName: item.name,
          description: item.description ?? undefined,
          subCategory: cat.name,
          imageUrl,
          kind: "group",
          price: minVar.price,
          priceText: minVar.priceText,
          soldOut: item.soldOut || variants.every((v) => v.soldOut),
          variants,
          optionGroups: [],
        });
      }
    }
    if (items.length > 0) out.push({ name: cat.name, items });
  }
  return out;
}

// ---- Order payload builder (matches handleSiteOrder in apps/customer/src/server/site/order-handlers.ts) ----

export function buildV2OrderPayload(input: {
  storeCode: string;
  checkoutToken: string;
  name: string;
  phone: string;
  email: string;
  fulfilment: "pickup" | "delivery";
  address: string;
  addressNotes: string;
  notes: string;
  geoLat: number | null;
  geoLng: number | null;
  payMethod: "cod" | "wallet";
  items: readonly CartLikeItem[];
  totalCentavos: bigint;
}) {
  return {
    store: input.storeCode,
    checkoutToken: input.checkoutToken,
    name: input.name,
    phone: input.phone,
    email: input.email,
    fulfilment: input.fulfilment,
    address: input.address,
    addressNotes: input.addressNotes,
    notes: input.notes,
    geoLat: input.fulfilment === "delivery" ? input.geoLat : null,
    geoLng: input.fulfilment === "delivery" ? input.geoLng : null,
    payMethod: input.payMethod,
    lines: input.items.map((it) => ({
      menuItemId: it.productId,
      variantId: it.variantId ?? "",
      quantity: it.qty,
      optionValueIds: it.modifiers.map((m) => m.valueId),
    })),
    total: formatCentavosPlain(input.totalCentavos),
  };
}

// ---- Status mapping ----

export function normalizeOrderStatus(status: string, isV2: boolean): string {
  if (!isV2) return status;
  if (status === "awaiting_payment") return "pending_payment";
  if (status === "placed") return "pending";
  return status;
}

// ---- QR link keeper: avoids swapping a signed 120s image URL on every 6s poll ----

export function createQrUrlKeeper(maxAgeMs = 100_000, now: () => number = () => Date.now()) {
  let heldUrl: string | null = null;
  let heldAt = 0;

  return {
    pick(nextUrl: string | null): string | null {
      if (!nextUrl) {
        heldUrl = null;
        heldAt = 0;
        return null;
      }
      const ts = now();
      if (heldUrl && ts - heldAt < maxAgeMs) return heldUrl;
      heldUrl = nextUrl;
      heldAt = ts;
      return heldUrl;
    },
    markFailed(freshUrl?: string | null): string | null {
      heldUrl = null;
      heldAt = 0;
      return freshUrl ? this.pick(freshUrl) : null;
    },
    reset(): void {
      heldUrl = null;
      heldAt = 0;
    },
  };
}
