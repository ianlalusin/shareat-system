// Storefront catalog (FoodPanda/Grab style): sticky category nav, item rows with
// photo + description + price, and an item-customization sheet (options → qty →
// sticky Add). Cart is client-side; the server is the price authority.

import { publicFetch } from "../lib/firebase-client";
import {
  addItem,
  cartCount,
  cartSubtotal,
  clearCart,
  getCart,
  onCartChange,
  peso,
  removeItem,
  setQty,
  type CartModifier,
} from "./shop-cart";
import { mountStorePicker, refreshStorePicker, getSelectedStoreId } from "./shop-store";

type ModValue = { id: string; name: string; priceDelta: number };
type OptionGroup = {
  id: string;
  name: string;
  selectionMode: "single" | "multi";
  required: boolean;
  minSelections?: number;
  maxSelections?: number;
  values: ModValue[];
};
type Variant = { productId: string; variantLabel: string; displayName: string; price: number; imageUrl: string | null };
type Item = {
  productId: string;
  name: string;
  displayName: string;
  description?: string;
  subCategory: string;
  imageUrl: string | null;
  kind: "single" | "group";
  price: number;
  variants?: Variant[];
  optionGroups?: OptionGroup[];
};
type Category = { name: string; items: Item[] };

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T | null;
const el = (html: string): HTMLElement => {
  const t = document.createElement("template");
  t.innerHTML = html.trim();
  return t.content.firstElementChild as HTMLElement;
};
const esc = (s: string) =>
  String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c] as string));
const slug = (s: string) => "cat-" + s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

let CATALOG: Category[] = [];

function setStatus(msg: string, kind: "info" | "error" = "info") {
  const s = $("shop-status");
  if (!s) return;
  s.textContent = msg;
  s.dataset.kind = kind;
  s.classList.toggle("hidden", !msg);
}

// ---- Catalog rendering ----
function imgBox(url: string | null, sizeClass: string): string {
  return url
    ? `<img src="${esc(url)}" alt="" loading="lazy" class="h-full w-full object-cover" />`
    : `<div class="flex h-full w-full items-center justify-center bg-sand text-ink-soft/50"><svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 3v8a2 2 0 0 0 2 2v8"/><path d="M5 3v6"/><path d="M9 3v6"/><path d="M17 21V3c-2 1.5-3 4-3 7 0 1.7 1 3 3 3"/></svg></div>`;
}

function row(item: Item): HTMLElement {
  const priceLabel = item.kind === "group" ? `from ${peso(item.price)}` : peso(item.price);
  const node = el(`
    <button type="button" class="card card-link group flex w-full items-stretch gap-3 p-3 text-left" data-product="${esc(item.productId)}">
      <div class="flex min-w-0 flex-1 flex-col">
        <div class="font-semibold leading-snug text-ink">${esc(item.displayName)}</div>
        ${item.description ? `<div class="mt-0.5 line-clamp-2 text-sm leading-snug text-ink-soft">${esc(item.description)}</div>` : ""}
        <div class="price mt-auto pt-1.5 text-brand">${esc(priceLabel)}</div>
      </div>
      <div class="relative h-24 w-24 shrink-0 overflow-hidden rounded-xl border border-line">
        ${imgBox(item.imageUrl, "")}
        <span class="absolute bottom-1 right-1 inline-flex h-8 w-8 items-center justify-center rounded-full bg-brand text-xl font-bold leading-none text-white group-hover:bg-brand-deep" aria-hidden="true">+</span>
      </div>
    </button>
  `);
  node.addEventListener("click", () => onTileClick(item));
  return node;
}

// Two category bars share the same chips: the sticky scrolling one (phones/tablets)
// and the wrapped one that sits in the page header on laptops and up.
const NAV_IDS = ["shop-category-nav", "shop-category-nav-wide"];
const navs = () => NAV_IDS.map((id) => $(id)).filter((n): n is HTMLElement => !!n);

function renderNav() {
  for (const nav of navs()) {
    if (CATALOG.length <= 1) {
      nav.classList.add("hidden");
      continue;
    }
    nav.innerHTML = "";
    for (const cat of CATALOG) {
      const chip = el(
        `<button type="button" data-cat="${esc(slug(cat.name))}" class="mr-2 inline-flex min-h-10 items-center rounded-full border border-line bg-white px-4 text-sm font-semibold text-ink-soft transition-colors hover:border-[#cdbfa8] data-[active]:border-brand data-[active]:bg-white data-[active]:text-brand data-[active]:ring-1 data-[active]:ring-brand">${esc(cat.name)}</button>`
      );
      chip.addEventListener("click", () => {
        const target = document.getElementById(slug(cat.name));
        if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
      });
      nav.appendChild(chip);
    }
    nav.classList.remove("hidden");
  }
  watchWideNav();
}

// On laptops and up the category chips sit in the page header. Once they scroll out of view
// (past the sticky site header) mark the sticky bar as "stuck" so CSS shows it under the
// site header; scrolled back up, it hides again. Phones/tablets always show the sticky bar.
let wideNavWatched = false;
function watchWideNav() {
  const wide = $("shop-category-nav-wide");
  const bar = $("shop-category-nav");
  if (wideNavWatched || !wide || !bar || !("IntersectionObserver" in window)) return;
  wideNavWatched = true;
  new IntersectionObserver(
    ([e]) => {
      const pastTop = !e.isIntersecting && e.boundingClientRect.bottom < 80;
      bar.toggleAttribute("data-stuck", pastTop);
    },
    { rootMargin: "-65px 0px 0px 0px", threshold: 0 }
  ).observe(wide);
}

function setActiveChip(catSlug: string) {
  for (const nav of navs()) {
    const scrolls = nav.id === "shop-category-nav" && nav.offsetParent !== null;
    nav.querySelectorAll<HTMLElement>("[data-cat]").forEach((c) => {
      if (c.dataset.cat === catSlug) {
        c.setAttribute("data-active", "");
        if (scrolls) c.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" });
      } else {
        c.removeAttribute("data-active");
      }
    });
  }
}

function render() {
  const root = $("shop-catalog");
  if (!root) return;
  root.innerHTML = "";
  if (CATALOG.length === 0) {
    root.appendChild(el(`<div class="card p-8 text-center text-ink-soft">No items available right now. Please check back soon.</div>`));
    return;
  }
  for (const cat of CATALOG) {
    const section = el(`<section id="${esc(slug(cat.name))}" class="mb-8 scroll-mt-[140px] lg:scroll-mt-36"><h2 class="mb-3 text-2xl md:text-[1.75rem]">${esc(cat.name)}</h2></section>`);
    const grid = el(`<div class="grid grid-cols-1 sm:grid-cols-2 gap-3"></div>`);
    for (const it of cat.items) grid.appendChild(row(it));
    section.appendChild(grid);
    root.appendChild(section);
  }
  // Scroll-spy: highlight the category nav chip for the section in view.
  const observer = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (e.isIntersecting) setActiveChip(e.target.id);
      }
    },
    { rootMargin: "-140px 0px -65% 0px", threshold: 0 }
  );
  CATALOG.forEach((c) => {
    const s = document.getElementById(slug(c.name));
    if (s) observer.observe(s);
  });
}

function onTileClick(item: Item) {
  const hasVariants = item.kind === "group" && (item.variants?.length || 0) > 0;
  const hasModifiers = (item.optionGroups?.length || 0) > 0;
  if (!hasVariants && !hasModifiers) {
    addItem(
      { productId: item.productId, variantId: null, name: item.displayName, unitPrice: item.price, modifiers: [], modifiersTotal: 0, imageUrl: item.imageUrl },
      1
    );
    openDrawer();
    return;
  }
  openItemSheet(item);
}

// ---- Item customization sheet ----
function openItemSheet(item: Item) {
  const modal = $("shop-item-modal");
  const body = $("shop-item-modal-body");
  const footer = $("shop-item-modal-footer");
  if (!modal || !body || !footer) return;

  const variants = item.variants || [];
  const groups = item.optionGroups || [];
  let selectedVariant: Variant | null = variants[0] || null;
  const selected = new Map<string, Set<string>>();
  let qty = 1;

  const basePrice = () => (selectedVariant ? selectedVariant.price : item.price);
  const modsTotal = () => {
    let t = 0;
    for (const g of groups) {
      const set = selected.get(g.id);
      if (!set) continue;
      for (const v of g.values) if (set.has(v.id)) t += v.priceDelta;
    }
    return t;
  };
  const unit = () => basePrice() + modsTotal();

  function groupRule(g: OptionGroup): string {
    if (g.selectionMode === "single") return g.required ? "Required · Pick 1" : "Optional";
    const max = g.maxSelections ? `up to ${g.maxSelections}` : "any";
    return g.required ? `Required · Pick ${max}` : `Optional · Pick ${max}`;
  }

  function renderBody() {
    const hero = `<div class="aspect-[16/10] w-full bg-sand">${imgBox(item.imageUrl, "")}</div>`;
    const head = `<div class="px-5 pt-4 pr-16"><h3 class="text-2xl leading-tight">${esc(item.name)}</h3>${
      item.description ? `<p class="mt-1 text-sm text-ink-soft">${esc(item.description)}</p>` : ""
    }</div>`;

    const variantHtml = variants.length
      ? `<div class="px-5 mt-5">
           <div class="mb-2 flex items-center justify-between gap-3"><span class="text-sm font-bold text-ink">Choose an option</span><span class="pill pill-brand">Required · Pick 1</span></div>
           <div class="space-y-2">
             ${variants
               .map(
                 (v) => `<button type="button" data-variant="${esc(v.productId)}" class="flex min-h-12 w-full items-center justify-between rounded-xl border px-4 py-3 text-left ${
                   selectedVariant?.productId === v.productId ? "border-ink bg-sand" : "border-line bg-white hover:border-[#cdbfa8]"
                 }">
                   <span class="font-medium text-ink">${esc(v.variantLabel || v.displayName)}</span>
                   <span class="flex items-center gap-2 text-sm"><span class="price text-ink">${esc(peso(v.price))}</span><span class="inline-flex h-5 w-5 items-center justify-center rounded-full border text-xs ${selectedVariant?.productId === v.productId ? "border-ink bg-ink text-white" : "border-[#cdbfa8] bg-white"}">${selectedVariant?.productId === v.productId ? "✓" : ""}</span></span>
                 </button>`
               )
               .join("")}
           </div>
         </div>`
      : "";

    const groupsHtml = groups
      .map((g) => {
        const set = selected.get(g.id) || new Set<string>();
        const opts = g.values
          .map((v) => {
            const on = set.has(v.id);
            const delta = v.priceDelta ? `+${peso(v.priceDelta)}` : "";
            const control =
              g.selectionMode === "single"
                ? `<span class="inline-flex h-5 w-5 items-center justify-center rounded-full border text-xs ${on ? "border-ink bg-ink text-white" : "border-[#cdbfa8] bg-white"}">${on ? "•" : ""}</span>`
                : `<span class="inline-flex h-5 w-5 items-center justify-center rounded border text-xs ${on ? "border-ink bg-ink text-white" : "border-[#cdbfa8] bg-white"}">${on ? "✓" : ""}</span>`;
            return `<button type="button" data-group="${esc(g.id)}" data-value="${esc(v.id)}" class="flex min-h-12 w-full items-center justify-between rounded-xl border px-4 py-3 text-left ${
              on ? "border-ink bg-sand" : "border-line bg-white hover:border-[#cdbfa8]"
            }">
              <span class="font-medium text-ink">${esc(v.name)}</span>
              <span class="flex items-center gap-2 text-sm text-ink-soft">${delta ? `<span class="price text-ink">${esc(delta)}</span>` : ""}${control}</span>
            </button>`;
          })
          .join("");
        return `<div class="px-5 mt-5">
          <div class="mb-2 flex items-center justify-between gap-3"><span class="text-sm font-bold text-ink">${esc(g.name)}</span><span class="pill ${g.required ? "pill-brand" : "pill-sand"}">${esc(groupRule(g))}</span></div>
          <div class="space-y-2">${opts}</div>
        </div>`;
      })
      .join("");

    body!.innerHTML = `${hero}${head}${variantHtml}${groupsHtml}<p data-sheet-err class="hidden mt-3 px-5 text-sm font-semibold text-brand-deep" role="alert"></p><div class="h-2"></div>`;

    body!.querySelectorAll<HTMLButtonElement>("[data-variant]").forEach((b) =>
      b.addEventListener("click", () => {
        selectedVariant = variants.find((v) => v.productId === b.dataset.variant) || selectedVariant;
        renderBody();
        renderFooter();
      })
    );
    body!.querySelectorAll<HTMLButtonElement>("[data-group]").forEach((b) =>
      b.addEventListener("click", () => {
        const gid = b.dataset.group!;
        const vid = b.dataset.value!;
        const g = groups.find((x) => x.id === gid)!;
        let set = selected.get(gid);
        if (!set) {
          set = new Set();
          selected.set(gid, set);
        }
        if (g.selectionMode === "single") {
          if (set.has(vid) && !g.required) {
            set.delete(vid); // optional single-select can be toggled off
          } else {
            set.clear();
            set.add(vid);
          }
        } else {
          if (set.has(vid)) set.delete(vid);
          else {
            if (g.maxSelections && set.size >= g.maxSelections) return; // respect max
            set.add(vid);
          }
        }
        renderBody();
        renderFooter();
      })
    );
  }

  function renderFooter() {
    footer!.innerHTML = `
      <div class="flex items-center gap-3">
        <div class="inline-flex items-center rounded-full border border-line bg-white">
          <button type="button" data-qty="-1" class="h-11 w-11 rounded-full text-xl text-ink hover:bg-sand" aria-label="Decrease">−</button>
          <span class="w-8 text-center font-semibold text-ink" data-qty-val>${qty}</span>
          <button type="button" data-qty="1" class="h-11 w-11 rounded-full text-xl text-ink hover:bg-sand" aria-label="Increase">+</button>
        </div>
        <button type="button" data-add class="btn btn-brand min-h-12 flex-1 text-base">Add · ${esc(peso(unit() * qty))}</button>
      </div>`;
    footer!.querySelector<HTMLButtonElement>('[data-qty="-1"]')?.addEventListener("click", () => {
      qty = Math.max(1, qty - 1);
      renderFooter();
    });
    footer!.querySelector<HTMLButtonElement>('[data-qty="1"]')?.addEventListener("click", () => {
      qty = Math.min(99, qty + 1);
      renderFooter();
    });
    footer!.querySelector<HTMLButtonElement>("[data-add]")?.addEventListener("click", onAdd);
  }

  function onAdd() {
    for (const g of groups) {
      if (g.required && !(selected.get(g.id)?.size)) {
        const err = body!.querySelector<HTMLElement>("[data-sheet-err]");
        if (err) {
          err.textContent = `Please choose ${g.name}.`;
          err.classList.remove("hidden");
        }
        return;
      }
    }
    const mods: CartModifier[] = [];
    for (const g of groups) {
      const set = selected.get(g.id);
      if (!set) continue;
      for (const v of g.values) if (set.has(v.id)) mods.push({ groupId: g.id, groupName: g.name, valueId: v.id, valueName: v.name, priceDelta: v.priceDelta });
    }
    addItem(
      {
        productId: item.productId,
        variantId: selectedVariant ? selectedVariant.productId : null,
        name: selectedVariant ? selectedVariant.displayName : item.displayName,
        unitPrice: basePrice(),
        modifiers: mods,
        modifiersTotal: modsTotal(),
        imageUrl: item.imageUrl,
      },
      qty
    );
    closeItemSheet();
    openDrawer();
  }

  renderBody();
  renderFooter();
  modal.classList.remove("hidden");
  document.body.style.overflow = "hidden";
}

function closeItemSheet() {
  $("shop-item-modal")?.classList.add("hidden");
  document.body.style.overflow = "";
}

// ---- Cart drawer ----
function openDrawer() {
  $("shop-cart-drawer")?.classList.remove("hidden");
  document.body.style.overflow = "hidden";
  renderCart();
}
function closeDrawer() {
  $("shop-cart-drawer")?.classList.add("hidden");
  document.body.style.overflow = "";
}

function renderCart() {
  const list = $("shop-cart-items");
  const sub = $("shop-cart-subtotal");
  const checkout = $("shop-cart-checkout") as HTMLAnchorElement | null;
  if (!list) return;
  const cart = getCart();
  list.innerHTML = "";
  if (cart.items.length === 0) {
    list.appendChild(el(`<p class="py-8 text-center text-ink-soft">Your cart is empty.</p>`));
  } else {
    for (const it of cart.items) {
      const mods = it.modifiers.map((m) => m.valueName).join(", ");
      const r = el(`
        <div class="flex gap-3 border-b border-line py-3">
          <div class="min-w-0 flex-1">
            <div class="font-semibold text-ink">${esc(it.name)}</div>
            ${mods ? `<div class="text-xs text-ink-soft">${esc(mods)}</div>` : ""}
            <div class="price mt-0.5 text-sm text-brand">${esc(peso((it.unitPrice + it.modifiersTotal) * it.qty))}</div>
          </div>
          <div class="flex shrink-0 items-center gap-1">
            <div class="inline-flex items-center rounded-full border border-line bg-white">
              <button type="button" data-dec class="h-10 w-10 rounded-full text-lg text-ink hover:bg-sand" aria-label="Decrease quantity">−</button>
              <span class="w-6 text-center text-sm font-semibold text-ink">${it.qty}</span>
              <button type="button" data-inc class="h-10 w-10 rounded-full text-lg text-ink hover:bg-sand" aria-label="Increase quantity">+</button>
            </div>
            <button type="button" data-rm class="inline-flex h-10 w-10 items-center justify-center rounded-full text-ink-soft hover:bg-sand hover:text-ink" aria-label="Remove"><svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button>
          </div>
        </div>
      `);
      r.querySelector("[data-dec]")?.addEventListener("click", () => setQty(it.key, it.qty - 1));
      r.querySelector("[data-inc]")?.addEventListener("click", () => setQty(it.key, it.qty + 1));
      r.querySelector("[data-rm]")?.addEventListener("click", () => removeItem(it.key));
      list.appendChild(r);
    }
  }
  if (sub) sub.textContent = peso(cartSubtotal());
  if (checkout) {
    const empty = cart.items.length === 0;
    checkout.classList.toggle("pointer-events-none", empty);
    checkout.classList.toggle("opacity-50", empty);
  }
}

function updateBadge() {
  const n = cartCount();
  const badge = $("shop-cart-count");
  if (badge) {
    badge.textContent = String(n);
    badge.classList.toggle("hidden", n === 0);
  }
}

async function init() {
  // WP-S2c: no App Check on /shop — the catalog and store list are public reads.
  // App Check (reCAPTCHA) starts on /shop/checkout, the first page that writes.

  // The cart trigger now lives in the sitewide Header (an <a href="/shop">
  // so it works from any page); on /shop itself, intercept the click to open
  // the in-page drawer instead of reloading.
  $("shop-cart-button")?.addEventListener("click", (e) => {
    e.preventDefault();
    openDrawer();
  });
  $("shop-cart-close")?.addEventListener("click", closeDrawer);
  $("shop-cart-backdrop")?.addEventListener("click", closeDrawer);
  $("shop-item-modal-close")?.addEventListener("click", closeItemSheet);
  $("shop-item-modal-backdrop")?.addEventListener("click", closeItemSheet);
  onCartChange(() => {
    updateBadge();
    renderCart();
  });
  updateBadge();

  // Location-based branch selection gates the menu: a store must be chosen
  // before the catalog loads. mountStorePicker() is the single source of
  // truth for "is a store currently selected" — it already validated the
  // cached id against the live open-branch list and cleared it if stale, so
  // we load the catalog only for what it just confirmed, never by
  // independently re-reading localStorage (that race is what used to leave
  // the "closed" message and the picker showing at the same time).
  const confirmedStoreId = await mountStorePicker();
  document.addEventListener("shareat:store-changed", () => {
    clearCart();
    void loadCatalog();
  });
  if (confirmedStoreId) await loadCatalog();
}

async function loadCatalog() {
  setStatus("Loading the menu…");
  try {
    const sid = getSelectedStoreId();
    const res = await publicFetch(`/api/storefront-catalog${sid ? `?storeId=${encodeURIComponent(sid)}` : ""}`);
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw new Error(data.error || `Failed (${res.status})`);
    if (!data.open) {
      // The selected branch closed between selection and this fetch (e.g. an
      // admin paused it mid-session). Don't dead-end on a stale catalog view —
      // re-derive the gate from the live branch list, which will show either
      // another open branch to pick or the real "nobody's open" message.
      setStatus("");
      $("shop-catalog")?.classList.add("hidden");
      const stillSelected = await refreshStorePicker();
      if (stillSelected) await loadCatalog();
      return;
    }
    CATALOG = (data.categories || []) as Category[];
    setStatus("");
    $("shop-catalog")?.classList.remove("hidden");
    renderNav();
    render();
  } catch (e: any) {
    setStatus(e?.message || "Could not load the menu. Please refresh.", "error");
  }
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
else init();
