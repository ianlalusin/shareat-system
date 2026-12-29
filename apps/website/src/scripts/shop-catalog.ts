// Storefront catalog (FoodPanda/Grab style): sticky category nav, item rows with
// photo + description + price, and an item-customization sheet (options → qty →
// sticky Add). Cart is client-side; the server is the price authority.

import { publicFetch } from "../lib/firebase-client";
import {
  convertV2MenuToCatalog,
  type ShopCategory,
  type ShopItem,
  type ShopOptionGroup,
  type ShopVariant,
  type V2ShopMenu,
} from "../lib/shop-data";
import { isV2StoreId, siteApiBase } from "../lib/site-branches";
import {
  addItem,
  cartCount,
  cartSubtotalCents,
  clearCart,
  getCart,
  onCartChange,
  peso,
  pesoCents,
  removeItem,
  setQty,
  type CartModifier,
} from "./shop-cart";
import {
  getSelectedStoreBackend,
  getSelectedStoreCode,
  getSelectedStoreId,
  mountStorePicker,
  refreshStorePicker,
} from "./shop-store";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T | null;
const el = (html: string): HTMLElement => {
  const t = document.createElement("template");
  t.innerHTML = html.trim();
  return t.content.firstElementChild as HTMLElement;
};
const esc = (s: string) =>
  String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c] as string));
const slug = (s: string) => "cat-" + s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

let CATALOG: ShopCategory[] = [];

function setStatus(msg: string, kind: "info" | "error" = "info") {
  const s = $("shop-status");
  if (!s) return;
  s.textContent = msg;
  s.dataset.kind = kind;
  s.classList.toggle("hidden", !msg);
}

// ---- Catalog rendering ----
function imgBox(url: string | null): string {
  return url
    ? `<img src="${esc(url)}" alt="" loading="lazy" class="h-full w-full object-cover" />`
    : `<div class="flex h-full w-full items-center justify-center bg-sand text-ink-soft/50"><svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 3v8a2 2 0 0 0 2 2v8"/><path d="M5 3v6"/><path d="M9 3v6"/><path d="M17 21V3c-2 1.5-3 4-3 7 0 1.7 1 3 3 3"/></svg></div>`;
}

function variantIdOf(item: ShopItem, variant: ShopVariant | null): string | null {
  if (variant) return variant.variantId ?? variant.productId;
  return item.variantId ?? null;
}

function row(item: ShopItem): HTMLElement {
  const soldOut = item.soldOut === true;
  const priceLabel = item.kind === "group" ? `from ${peso(item.price)}` : peso(item.price);
  const node = el(`
    <button type="button" ${soldOut ? "disabled" : ""} class="card ${soldOut ? "cursor-not-allowed opacity-50" : "card-link group"} flex w-full items-stretch gap-3 p-3 text-left" data-product="${esc(item.productId)}">
      <div class="flex min-w-0 flex-1 flex-col">
        <div class="font-semibold leading-snug text-ink" data-name></div>
        ${item.description ? `<div class="mt-0.5 line-clamp-2 text-sm leading-snug text-ink-soft" data-desc></div>` : ""}
        <div class="mt-auto flex flex-wrap items-center gap-2 pt-1.5">
          <span class="price text-brand">${esc(priceLabel)}</span>
          ${soldOut ? `<span class="pill pill-sand">Sold out</span>` : ""}
        </div>
      </div>
      <div class="relative h-24 w-24 shrink-0 overflow-hidden rounded-xl border border-line">
        ${imgBox(item.imageUrl)}
        ${soldOut ? "" : `<span class="absolute bottom-1 right-1 inline-flex h-8 w-8 items-center justify-center rounded-full bg-brand text-xl font-bold leading-none text-white group-hover:bg-brand-deep" aria-hidden="true">+</span>`}
      </div>
    </button>
  `);
  const nameEl = node.querySelector("[data-name]");
  if (nameEl) nameEl.textContent = item.displayName;
  const descEl = node.querySelector("[data-desc]");
  if (descEl && item.description) descEl.textContent = item.description;
  if (!soldOut) node.addEventListener("click", () => onTileClick(item));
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
        `<button type="button" data-cat="${esc(slug(cat.name))}" class="mr-2 inline-flex min-h-10 items-center rounded-full border border-line bg-white px-4 text-sm font-semibold text-ink-soft transition-colors hover:border-[#cdbfa8] data-[active]:border-brand data-[active]:bg-white data-[active]:text-brand data-[active]:ring-1 data-[active]:ring-brand"></button>`
      );
      chip.textContent = cat.name;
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
    const section = document.createElement("section");
    section.id = slug(cat.name);
    section.className = "mb-8 scroll-mt-[140px] lg:scroll-mt-36";
    const h2 = document.createElement("h2");
    h2.className = "mb-3 text-2xl md:text-[1.75rem]";
    h2.textContent = cat.name;
    section.appendChild(h2);
    const grid = el(`<div class="grid grid-cols-1 sm:grid-cols-2 gap-3"></div>`);
    for (const it of cat.items) grid.appendChild(row(it));
    section.appendChild(grid);
    root.appendChild(section);
  }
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

function currentOwner(): { backend: "v1" | "v2"; storeId: string } | undefined {
  const id = getSelectedStoreId();
  if (!id) return undefined;
  const backend = getSelectedStoreBackend() ?? (isV2StoreId(id) ? "v2" : "v1");
  return { backend, storeId: id };
}

function onTileClick(item: ShopItem) {
  if (item.soldOut) return;
  const hasVariants = item.kind === "group" && (item.variants?.length || 0) > 0;
  const hasModifiers = (item.optionGroups?.length || 0) > 0;
  if (!hasVariants && !hasModifiers) {
    addItem(
      {
        productId: item.productId,
        variantId: variantIdOf(item, null),
        name: item.displayName,
        unitPrice: item.price,
        unitPriceText: item.priceText,
        modifiers: [],
        modifiersTotal: 0,
        imageUrl: item.imageUrl,
      },
      1,
      currentOwner(),
    );
    openDrawer();
    return;
  }
  openItemSheet(item);
}

// ---- Item customization sheet ----
function openItemSheet(item: ShopItem) {
  const modal = $("shop-item-modal");
  const body = $("shop-item-modal-body");
  const footer = $("shop-item-modal-footer");
  if (!modal || !body || !footer) return;

  const variants = item.variants || [];
  let selectedVariant: ShopVariant | null =
    variants.find((v) => !v.soldOut) || variants[0] || null;
  const selected = new Map<string, Set<string>>();
  let qty = 1;

  // Choices belong to the picked size when it defines its own optionGroups (v2),
  // falling back to the dish-level groups for v1 items.
  const currentGroups = (): ShopOptionGroup[] => {
    if (selectedVariant && Array.isArray(selectedVariant.optionGroups)) {
      return selectedVariant.optionGroups;
    }
    return item.optionGroups || [];
  };

  const basePrice = () => (selectedVariant ? selectedVariant.price : item.price);
  const basePriceText = () => (selectedVariant ? selectedVariant.priceText : item.priceText);
  const modsTotal = () => {
    let t = 0;
    for (const g of currentGroups()) {
      const set = selected.get(g.id);
      if (!set) continue;
      for (const v of g.values) if (set.has(v.id)) t += v.priceDelta;
    }
    return t;
  };
  const unit = () => basePrice() + modsTotal();

  function groupRule(g: ShopOptionGroup): string {
    if (g.selectionMode === "single") return g.required ? "Required · Pick 1" : "Optional";
    const max = g.maxSelections ? `up to ${g.maxSelections}` : "any";
    return g.required ? `Required · Pick ${max}` : `Optional · Pick ${max}`;
  }

  function variantKey(v: ShopVariant): string {
    return v.variantId ?? v.productId;
  }

  function renderBody() {
    const groups = currentGroups();
    body!.innerHTML = "";
    body!.appendChild(el(`<div class="aspect-[16/10] w-full bg-sand">${imgBox(item.imageUrl)}</div>`));

    const head = document.createElement("div");
    head.className = "px-5 pt-4 pr-16";
    const h3 = document.createElement("h3");
    h3.className = "text-2xl leading-tight";
    h3.textContent = item.name;
    head.appendChild(h3);
    if (item.description) {
      const p = document.createElement("p");
      p.className = "mt-1 text-sm text-ink-soft";
      p.textContent = item.description;
      head.appendChild(p);
    }
    body!.appendChild(head);

    if (variants.length) {
      const wrap = document.createElement("div");
      wrap.className = "px-5 mt-5";
      wrap.appendChild(
        el(`<div class="mb-2 flex items-center justify-between gap-3"><span class="text-sm font-bold text-ink">Choose an option</span><span class="pill pill-brand">Required · Pick 1</span></div>`),
      );
      const list = document.createElement("div");
      list.className = "space-y-2";
      for (const v of variants) {
        const key = variantKey(v);
        const on = !!selectedVariant && variantKey(selectedVariant) === key;
        const vSoldOut = v.soldOut === true;
        const btn = document.createElement("button");
        btn.type = "button";
        btn.disabled = vSoldOut;
        btn.dataset.variant = key;
        btn.className = `flex min-h-12 w-full items-center justify-between rounded-xl border px-4 py-3 text-left ${
          vSoldOut
            ? "cursor-not-allowed border-line bg-white opacity-50"
            : on
              ? "border-ink bg-sand"
              : "border-line bg-white hover:border-[#cdbfa8]"
        }`;
        const label = document.createElement("span");
        label.className = "font-medium text-ink";
        label.textContent = v.variantLabel || v.displayName;
        const right = document.createElement("span");
        right.className = "flex items-center gap-2 text-sm";
        const priceSpan = document.createElement("span");
        priceSpan.className = "price text-ink";
        priceSpan.textContent = peso(v.price);
        right.appendChild(priceSpan);
        if (vSoldOut) {
          const pill = document.createElement("span");
          pill.className = "pill pill-sand";
          pill.textContent = "Sold out";
          right.appendChild(pill);
        } else {
          const radio = document.createElement("span");
          radio.className = `inline-flex h-5 w-5 items-center justify-center rounded-full border text-xs ${
            on ? "border-ink bg-ink text-white" : "border-[#cdbfa8] bg-white"
          }`;
          radio.textContent = on ? "✓" : "";
          right.appendChild(radio);
        }
        btn.appendChild(label);
        btn.appendChild(right);
        if (!vSoldOut) {
          btn.addEventListener("click", () => {
            selectedVariant = v;
            selected.clear(); // choices belong to the picked size
            renderBody();
            renderFooter();
          });
        }
        list.appendChild(btn);
      }
      wrap.appendChild(list);
      body!.appendChild(wrap);
    }

    for (const g of groups) {
      const set = selected.get(g.id) || new Set<string>();
      const wrap = document.createElement("div");
      wrap.className = "px-5 mt-5";
      const header = document.createElement("div");
      header.className = "mb-2 flex items-center justify-between gap-3";
      const gTitle = document.createElement("span");
      gTitle.className = "text-sm font-bold text-ink";
      gTitle.textContent = g.name;
      const gPill = document.createElement("span");
      gPill.className = `pill ${g.required ? "pill-brand" : "pill-sand"}`;
      gPill.textContent = groupRule(g);
      header.appendChild(gTitle);
      header.appendChild(gPill);
      wrap.appendChild(header);

      const opts = document.createElement("div");
      opts.className = "space-y-2";
      for (const v of g.values) {
        const on = set.has(v.id);
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = `flex min-h-12 w-full items-center justify-between rounded-xl border px-4 py-3 text-left ${
          on ? "border-ink bg-sand" : "border-line bg-white hover:border-[#cdbfa8]"
        }`;
        const vName = document.createElement("span");
        vName.className = "font-medium text-ink";
        vName.textContent = v.name;
        const right = document.createElement("span");
        right.className = "flex items-center gap-2 text-sm text-ink-soft";
        if (v.priceDelta) {
          const delta = document.createElement("span");
          delta.className = "price text-ink";
          delta.textContent = `+${peso(v.priceDelta)}`;
          right.appendChild(delta);
        }
        const ctrl = document.createElement("span");
        ctrl.className = `inline-flex h-5 w-5 items-center justify-center ${
          g.selectionMode === "single" ? "rounded-full" : "rounded"
        } border text-xs ${on ? "border-ink bg-ink text-white" : "border-[#cdbfa8] bg-white"}`;
        ctrl.textContent = on ? (g.selectionMode === "single" ? "•" : "✓") : "";
        right.appendChild(ctrl);
        btn.appendChild(vName);
        btn.appendChild(right);
        btn.addEventListener("click", () => {
          let cur = selected.get(g.id);
          if (!cur) {
            cur = new Set();
            selected.set(g.id, cur);
          }
          if (g.selectionMode === "single") {
            if (cur.has(v.id) && !g.required) cur.delete(v.id);
            else {
              cur.clear();
              cur.add(v.id);
            }
          } else {
            if (cur.has(v.id)) cur.delete(v.id);
            else {
              if (g.maxSelections && cur.size >= g.maxSelections) return;
              cur.add(v.id);
            }
          }
          renderBody();
          renderFooter();
        });
        opts.appendChild(btn);
      }
      wrap.appendChild(opts);
      body!.appendChild(wrap);
    }

    const errP = document.createElement("p");
    errP.dataset.sheetErr = "";
    errP.className = "hidden mt-3 px-5 text-sm font-semibold text-brand-deep";
    errP.setAttribute("role", "alert");
    body!.appendChild(errP);
    body!.appendChild(el(`<div class="h-2"></div>`));
  }

  function renderFooter() {
    const blocked = selectedVariant?.soldOut === true;
    footer!.innerHTML = `
      <div class="flex items-center gap-3">
        <div class="inline-flex items-center rounded-full border border-line bg-white">
          <button type="button" data-qty="-1" class="h-11 w-11 rounded-full text-xl text-ink hover:bg-sand" aria-label="Decrease">−</button>
          <span class="w-8 text-center font-semibold text-ink" data-qty-val>${qty}</span>
          <button type="button" data-qty="1" class="h-11 w-11 rounded-full text-xl text-ink hover:bg-sand" aria-label="Increase">+</button>
        </div>
        <button type="button" data-add ${blocked ? "disabled" : ""} class="btn btn-brand min-h-12 flex-1 text-base disabled:opacity-50">${blocked ? "Sold out" : `Add · ${esc(peso(unit() * qty))}`}</button>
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
    if (selectedVariant?.soldOut) return;
    const groups = currentGroups();
    for (const g of groups) {
      if (g.required && !selected.get(g.id)?.size) {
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
      for (const v of g.values) {
        if (set.has(v.id)) {
          mods.push({
            groupId: g.id,
            groupName: g.name,
            valueId: v.id,
            valueName: v.name,
            priceDelta: v.priceDelta,
            priceDeltaText: v.priceDeltaText,
          });
        }
      }
    }
    addItem(
      {
        productId: item.productId,
        variantId: variantIdOf(item, selectedVariant),
        name: selectedVariant ? selectedVariant.displayName : item.displayName,
        unitPrice: basePrice(),
        unitPriceText: basePriceText(),
        modifiers: mods,
        modifiersTotal: modsTotal(),
        imageUrl: item.imageUrl,
      },
      qty,
      currentOwner(),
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
            <div class="font-semibold text-ink" data-name></div>
            ${mods ? `<div class="text-xs text-ink-soft" data-mods></div>` : ""}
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
      const nameEl = r.querySelector("[data-name]");
      if (nameEl) nameEl.textContent = it.name;
      const modsEl = r.querySelector("[data-mods]");
      if (modsEl) modsEl.textContent = mods;
      r.querySelector("[data-dec]")?.addEventListener("click", () => setQty(it.key, it.qty - 1));
      r.querySelector("[data-inc]")?.addEventListener("click", () => setQty(it.key, it.qty + 1));
      r.querySelector("[data-rm]")?.addEventListener("click", () => removeItem(it.key));
      list.appendChild(r);
    }
  }
  if (sub) sub.textContent = pesoCents(cartSubtotalCents());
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
    const isV2 = !!sid && isV2StoreId(sid);
    if (isV2) {
      const base = siteApiBase();
      const ref = getSelectedStoreCode() || sid;
      const res = await fetch(`${base}/api/site/menu?store=${encodeURIComponent(ref)}`, { credentials: "omit" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) throw new Error(data.error || `Failed (${res.status})`);
      if (!data.open) {
        setStatus("");
        $("shop-catalog")?.classList.add("hidden");
        const stillSelected = await refreshStorePicker();
        if (stillSelected) await loadCatalog();
        return;
      }
      CATALOG = convertV2MenuToCatalog(data as V2ShopMenu, base);
      setStatus("");
      $("shop-catalog")?.classList.remove("hidden");
      renderNav();
      render();
      return;
    }

    const res = await publicFetch(`/api/storefront-catalog${sid ? `?storeId=${encodeURIComponent(sid)}` : ""}`);
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw new Error(data.error || `Failed (${res.status})`);
    if (!data.open) {
      setStatus("");
      $("shop-catalog")?.classList.add("hidden");
      const stillSelected = await refreshStorePicker();
      if (stillSelected) await loadCatalog();
      return;
    }
    CATALOG = (data.categories || []) as ShopCategory[];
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
