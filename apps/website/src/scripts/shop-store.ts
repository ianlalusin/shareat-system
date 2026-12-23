// Storefront store picker: prompts for the buyer's location, lists the branch(es)
// that serve them — delivery and pickup are each gated by their own per-store
// radius (pickup defaults to unlimited until a manager sets one) — persists the
// choice, and drives the catalog + checkout. Distance is computed client-side
// (haversine) — no Maps/geocoding cost.

import { publicFetch } from "../lib/firebase-client";
import { fallbackContactHtml } from "../lib/friendly-error";
import {
  deliverableStores,
  pickupableStores,
  type StorefrontStore,
  type RankedStore,
  type LatLng,
} from "../lib/store-eligibility";

const LS_STORE = "shareat_store_id";
const LS_MODE = "shareat_fulfillment_mode";
let cache: StorefrontStore[] | null = null;

export function getSelectedStoreId(): string | null {
  try { return localStorage.getItem(LS_STORE); } catch { return null; }
}
export function getFulfillmentMode(): "delivery" | "pickup" {
  try { return localStorage.getItem(LS_MODE) === "pickup" ? "pickup" : "delivery"; } catch { return "delivery"; }
}
export function setSelectedStoreId(id: string) {
  try { localStorage.setItem(LS_STORE, id); } catch {}
  document.dispatchEvent(new CustomEvent("shareat:store-changed", { detail: { id } }));
}
function clearSelectedStoreId() {
  try { localStorage.removeItem(LS_STORE); } catch {}
}

export async function loadStores(force = false): Promise<StorefrontStore[]> {
  if (cache && !force) return cache;
  const res = await publicFetch("/api/storefront-stores");
  const json = await res.json().catch(() => ({}));
  // A failed request is not "no branch is open": let the caller show the can't-load screen.
  if (!res.ok || !Array.isArray(json.stores)) throw new Error("stores_unavailable");
  cache = Array.isArray(json.stores) ? (json.stores as StorefrontStore[]) : [];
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

/**
 * Mounts the storefront gate and returns the currently-confirmed store id,
 * or null when the gate is showing something else instead (no branch open
 * anywhere, or the picker waiting on a choice). Callers must treat this
 * return value as the single source of truth for "is a store selected" —
 * a stale localStorage id that no longer matches an open branch is cleared
 * here, not left for the caller to independently re-read and act on, which
 * was the root cause of the closed-message and picker rendering at once.
 */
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
    // /api/storefront-stores already filters to branches open right now, so
    // an empty list is the ONLY condition that means "nobody is taking
    // online orders" — a single closed branch with others still open must
    // never reach this state, it falls through to the picker below instead.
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
    chip.innerHTML =
      `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/></svg>` +
      `<span>${esc(name)} · Change</span>`;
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
      b.addEventListener("click", () => { try { localStorage.setItem(LS_MODE, b.dataset.mode!); } catch {} render(buyer, b.dataset.mode as any, ""); }));

    gate.querySelector("#store-locate")?.addEventListener("click", async () => {
      const btn = gate.querySelector("#store-locate") as HTMLButtonElement | null;
      if (btn) { btn.disabled = true; btn.textContent = "Locating…"; }
      const loc = await getBuyerLocation();
      render(loc, mode, loc ? "" : "Couldn't get your location — choose a branch below.");
    });

    gate.querySelectorAll<HTMLElement>("[data-store]").forEach((b) =>
      b.addEventListener("click", () => {
        const id = b.dataset.store!;
        try { localStorage.setItem(LS_MODE, mode); } catch {}
        setSelectedStoreId(id);
        gate.classList.add("hidden");
        catalog?.classList.remove("hidden");
        const chosen = stores.find((s) => s.id === id);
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
  if (selected && stores.some((s) => s.id === selected)) {
    setChip(stores.find((s) => s.id === selected)!.name);
    gate.classList.add("hidden");
    catalog?.classList.remove("hidden");
    return selected;
  }
  // Cached selection (if any) no longer matches a currently-open branch —
  // clear it rather than leave it for another code path to trust later, and
  // show the real list of open branches instead of a dead "closed" state.
  clearSelectedStoreId();
  open();
  return null;
}

/** Re-fetches the open-branch list (bypassing the cache) and re-renders the
 * gate. Used when a previously-confirmed store turns out to have closed
 * between selection and catalog load. */
export function refreshStorePicker(): Promise<string | null> {
  return mountStorePicker(true);
}
