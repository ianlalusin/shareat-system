// Storefront store picker: prompts for the buyer's location, lists the branch(es)
// that serve them (merging v2 live branches and v1 branches without duplicates),
// persists the choice + backend, and drives the catalog + checkout. Distance is
// computed client-side (haversine) — no Maps/geocoding cost.

import { publicFetch } from "../lib/firebase-client";
import { fallbackContactHtml } from "../lib/friendly-error";
import { isCrossBackendStale, mergeBranchLists, type V2StoreRow } from "../lib/shop-data";
import { hasCodedBranch, isV2StoreId, readEmbeddedBranches, siteApiBase } from "../lib/site-branches";
import {
  deliverableStores,
  pickupableStores,
  type StorefrontStore,
  type RankedStore,
  type LatLng,
} from "../lib/store-eligibility";
import { clearCart, getCart } from "./shop-cart";

const LS_STORE = "shareat_store_id";
const LS_BACKEND = "shareat_store_backend";
const LS_CODE = "shareat_store_code";
const LS_MODE = "shareat_fulfillment_mode";
const V2_LIST_TIMEOUT_MS = 8000;

let cache: StorefrontStore[] | null = null;
let v2Cache: { stores: V2StoreRow[]; failed: boolean } | null = null;

export function getSelectedStoreId(): string | null {
  try { return localStorage.getItem(LS_STORE); } catch { return null; }
}
export function getSelectedStoreBackend(): "v1" | "v2" | null {
  try {
    const raw = localStorage.getItem(LS_BACKEND);
    if (raw === "v1" || raw === "v2") return raw;
    const id = localStorage.getItem(LS_STORE);
    return id ? (isV2StoreId(id) ? "v2" : "v1") : null;
  } catch {
    return null;
  }
}
export function getSelectedStoreCode(): string | null {
  try { return localStorage.getItem(LS_CODE); } catch { return null; }
}
export function getFulfillmentMode(): "delivery" | "pickup" {
  try { return localStorage.getItem(LS_MODE) === "pickup" ? "pickup" : "delivery"; } catch { return "delivery"; }
}
export function setSelectedStoreId(id: string, meta?: { backend?: "v1" | "v2"; storeCode?: string | null }) {
  const backend = meta?.backend ?? (isV2StoreId(id) ? "v2" : "v1");
  try {
    localStorage.setItem(LS_STORE, id);
    localStorage.setItem(LS_BACKEND, backend);
    if (meta?.storeCode) localStorage.setItem(LS_CODE, meta.storeCode);
    else localStorage.removeItem(LS_CODE);
  } catch {}
  document.dispatchEvent(new CustomEvent("shareat:store-changed", { detail: { id, backend, storeCode: meta?.storeCode ?? null } }));
}
export function clearSelectedStoreId() {
  try {
    localStorage.removeItem(LS_STORE);
    localStorage.removeItem(LS_BACKEND);
    localStorage.removeItem(LS_CODE);
  } catch {}
}

export async function fetchV2StoresRaw(force = false): Promise<{ stores: V2StoreRow[]; failed: boolean }> {
  const base = siteApiBase();
  const branches = readEmbeddedBranches();
  if (!base || !hasCodedBranch(branches)) return { stores: [], failed: false };
  if (v2Cache && !force) return v2Cache;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), V2_LIST_TIMEOUT_MS);
  try {
    const res = await fetch(`${base}/api/site/stores`, { credentials: "omit", signal: controller.signal });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || json?.ok !== true || !Array.isArray(json.stores)) {
      v2Cache = { stores: [], failed: true };
      return v2Cache;
    }
    v2Cache = { stores: json.stores as V2StoreRow[], failed: false };
    return v2Cache;
  } catch {
    v2Cache = { stores: [], failed: true };
    return v2Cache;
  } finally {
    clearTimeout(timer);
  }
}

export async function loadStores(force = false): Promise<StorefrontStore[]> {
  if (cache && !force) return cache;
  const base = siteApiBase();
  const branches = readEmbeddedBranches();

  // No PUBLIC_SITE_API_BASE or no coded branch -> today's single v1 call and nothing else.
  if (!base || !hasCodedBranch(branches)) {
    const res = await publicFetch("/api/storefront-stores");
    const json = await res.json().catch(() => ({}));
    if (!res.ok || !Array.isArray(json.stores)) throw new Error("stores_unavailable");
    cache = json.stores as StorefrontStore[];
    v2Cache = { stores: [], failed: false };
    return cache;
  }

  const [v1Res, v2Res] = await Promise.all([
    publicFetch("/api/storefront-stores")
      .then(async (res) => {
        const json = await res.json().catch(() => ({}));
        if (!res.ok || !Array.isArray(json.stores)) return { stores: [] as StorefrontStore[], failed: true };
        return { stores: json.stores as StorefrontStore[], failed: false };
      })
      .catch(() => ({ stores: [] as StorefrontStore[], failed: true })),
    fetchV2StoresRaw(force),
  ]);

  const merged = mergeBranchLists({
    v1Stores: v1Res.stores,
    v2Stores: v2Res.stores,
    v1Failed: v1Res.failed,
    v2Failed: v2Res.failed,
    branches,
  });
  if (merged.failed) throw new Error("stores_unavailable");
  cache = merged.stores;
  return cache;
}

export function getBuyerLocation(): Promise<LatLng | null> {
  return new Promise((resolve) => {
    if (!navigator.geolocation) return resolve(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
      () => resolve(null),
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 60000 },
    );
  });
}

/** Build the picker list for a fulfillment mode given an optional buyer location. */
export function pickerList(stores: StorefrontStore[], buyer: LatLng | null, mode: "delivery" | "pickup"): RankedStore[] {
  if (!buyer) {
    return stores.map((s) => ({
      ...s,
      distanceKm: NaN,
      deliverable: s.deliveryEnabled !== false,
      pickupable: s.pickupEnabled !== false,
    })) as RankedStore[];
  }
  return mode === "delivery" ? deliverableStores(stores, buyer) : pickupableStores(stores, buyer);
}

function esc(s: string): string {
  return String(s || "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string));
}

export async function mountStorePicker(force = false): Promise<string | null> {
  const gate = document.getElementById("shop-gate");
  const chip = document.getElementById("shop-store-chip");
  const catalog = document.getElementById("shop-catalog");
  const nav = document.getElementById("shop-category-nav");
  if (!gate) return null;

  let stores: StorefrontStore[] = [];
  try {
    stores = await loadStores(force);
  } catch {
    gate.innerHTML = `
      <div class="card mx-auto max-w-md p-6 text-center" role="alert">
        <h2 class="text-2xl">Ordering isn't loading right now</h2>
        <p class="mt-2 text-ink-soft">Check your connection and try again. You can also order by phone or Messenger.</p>
        <button type="button" class="btn btn-brand mt-5 min-h-11" onclick="location.reload()">Try again</button>
      </div>
      <div class="mx-auto mt-4 max-w-md rounded-2xl border border-line bg-white p-4 md:p-5">${fallbackContactHtml("shop-fallback")}</div>`;
    gate.classList.remove("hidden");
    catalog?.classList.add("hidden");
    return null;
  }

  if (stores.length === 0) {
    clearSelectedStoreId();
    gate.innerHTML = `
      <div class="card mx-auto max-w-md p-6 text-center">
        <h2 class="text-2xl">We're not taking online orders right now</h2>
        <p class="mt-2 text-ink-soft">Please check back soon, or visit a branch.</p>
        <a href="/branches" class="btn btn-brand mt-5 min-h-11">Find a branch</a>
      </div>`;
    gate.classList.remove("hidden");
    catalog?.classList.add("hidden");
    nav?.classList.add("hidden");
    chip?.classList.add("hidden");
    return null;
  }

  const setChip = (name: string) => {
    if (!chip) return;
    chip.textContent = "";
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("width", "16");
    svg.setAttribute("height", "16");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "2");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    svg.innerHTML = `<path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/>`;
    const span = document.createElement("span");
    span.textContent = `${name} · Change`;
    chip.appendChild(svg);
    chip.appendChild(span);
    chip.classList.remove("hidden");
  };

  const render = (buyer: LatLng | null, mode: "delivery" | "pickup", note = "") => {
    const list = pickerList(stores, buyer, mode);
    const rows = list.map((s) => {
      const dist = Number.isFinite(s.distanceKm) ? `${s.distanceKm.toFixed(1)} km away` : "";
      const blocked = mode === "delivery" ? !s.deliverable : !s.pickupable;
      const blockedLabel = mode === "delivery" ? "Outside delivery area" : "Outside pickup area";
      const meta = [esc(s.address || ""), dist, blocked ? blockedLabel : ""].filter(Boolean).join(" · ");
      return `<button data-store="${esc(s.id)}" ${blocked ? "disabled" : ""}
        class="min-h-14 w-full rounded-xl border border-line bg-white px-4 py-3 text-left transition-colors ${blocked ? "cursor-not-allowed opacity-50" : "hover:border-ink hover:bg-sand"}">
        <div class="font-semibold text-ink">${esc(s.name)}</div>
        <div class="text-sm text-ink-soft">${meta}</div>
      </button>`;
    }).join("");
    const emptyList = !!buyer && list.length === 0;
    const emptyMessage = mode === "delivery"
      ? "No branch delivers to you yet — try <b>Pickup</b>."
      : "No branch is close enough for pickup — try a different location.";
    gate.innerHTML = `
      <div class="card mx-auto max-w-md p-6">
        <h2 class="text-center text-2xl">Choose your branch</h2>
        <p class="mt-1 text-center text-sm text-ink-soft">We'll show the branches that serve your area.</p>
        <div class="mt-4 grid grid-cols-2 gap-2">
          <button data-mode="delivery" class="min-h-11 rounded-full border py-2 text-sm font-semibold transition-colors ${mode === "delivery" ? "border-ink bg-ink text-white" : "border-line bg-white text-ink hover:border-[#cdbfa8]"}">Delivery</button>
          <button data-mode="pickup" class="min-h-11 rounded-full border py-2 text-sm font-semibold transition-colors ${mode === "pickup" ? "border-ink bg-ink text-white" : "border-line bg-white text-ink hover:border-[#cdbfa8]"}">Pickup</button>
        </div>
        <button id="store-locate" class="btn btn-outline mt-3 min-h-11 w-full text-sm"><svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 21s-7-6.1-7-11a7 7 0 0 1 14 0c0 4.9-7 11-7 11z"/><circle cx="12" cy="10" r="2.5"/></svg>Find my location</button>
        ${note ? `<p class="mt-3 text-center text-sm font-semibold text-brand-deep">${esc(note)}</p>` : ""}
        ${emptyList ? `<p class="mt-3 text-center text-sm text-ink-soft">${emptyMessage}</p>` : ""}
        <div class="mt-4 space-y-2">${rows || `<p class="text-center text-sm text-ink-soft">No branches available.</p>`}</div>
      </div>`;

    gate.querySelectorAll<HTMLElement>("[data-mode]").forEach((b) =>
      b.addEventListener("click", () => { try { localStorage.setItem(LS_MODE, b.dataset.mode!); } catch {} render(buyer, b.dataset.mode as "delivery" | "pickup", ""); }));

    gate.querySelector("#store-locate")?.addEventListener("click", async () => {
      const btn = gate.querySelector("#store-locate") as HTMLButtonElement | null;
      if (btn) { btn.disabled = true; btn.textContent = "Locating…"; }
      const loc = await getBuyerLocation();
      render(loc, mode, loc ? "" : "Couldn't get your location — choose a branch below.");
    });

    gate.querySelectorAll<HTMLElement>("[data-store]").forEach((b) =>
      b.addEventListener("click", () => {
        const id = b.dataset.store!;
        const chosen = stores.find((s) => s.id === id);
        try { localStorage.setItem(LS_MODE, mode); } catch {}
        setSelectedStoreId(id, { backend: chosen?.backend ?? (isV2StoreId(id) ? "v2" : "v1"), storeCode: chosen?.storeCode ?? null });
        gate.classList.add("hidden");
        catalog?.classList.remove("hidden");
        if (chosen) setChip(chosen.name);
      }));
  };

  const open = () => {
    gate.classList.remove("hidden");
    catalog?.classList.add("hidden");
    nav?.classList.add("hidden");
    render(null, getFulfillmentMode());
  };

  chip?.addEventListener("click", open);

  const selected = getSelectedStoreId();
  const cart = getCart();
  const branches = readEmbeddedBranches();
  const stale = isCrossBackendStale({
    selectedStoreId: selected,
    storedBackend: (() => {
      try {
        const raw = localStorage.getItem(LS_BACKEND);
        return raw === "v1" || raw === "v2" ? raw : null;
      } catch {
        return null;
      }
    })(),
    cartBackend: cart.backend ?? null,
    cartHasItems: cart.items.length > 0,
    cartStoreId: cart.storeId ?? null,
    v2Stores: v2Cache?.stores ?? [],
    v2Failed: v2Cache?.failed ?? false,
    branches,
  });

  if (stale) {
    clearCart();
    clearSelectedStoreId();
    open();
    return null;
  }

  if (selected && stores.some((s) => s.id === selected)) {
    const chosen = stores.find((s) => s.id === selected)!;
    // Keep backend/code persisted cleanly if migrating from an older session.
    try {
      localStorage.setItem(LS_BACKEND, chosen.backend ?? (isV2StoreId(selected) ? "v2" : "v1"));
      if (chosen.storeCode) localStorage.setItem(LS_CODE, chosen.storeCode);
      else localStorage.removeItem(LS_CODE);
    } catch {}
    setChip(chosen.name);
    gate.classList.add("hidden");
    catalog?.classList.remove("hidden");
    return selected;
  }

  clearSelectedStoreId();
  open();
  return null;
}

export function refreshStorePicker(): Promise<string | null> {
  return mountStorePicker(true);
}
