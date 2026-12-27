// Storefront checkout: fulfillment + payment choice, OTP-verified contact, and
// order placement. The server recomputes all money — values here are display only.

import { appCheckedFetch, getAppCheckInstance, publicFetch } from "../lib/firebase-client";
import {
  buildV2OrderPayload,
  cartTotalCentavos,
  formatPesoCentavos,
  isCrossBackendStale,
  toCentavos,
} from "../lib/shop-data";
import { isV2StoreId, readEmbeddedBranches, siteApiBase } from "../lib/site-branches";
import { clearCart, getCart, cartSubtotalCents } from "./shop-cart";
import {
  clearSelectedStoreId,
  fetchV2StoresRaw,
  getSelectedStoreBackend,
  getSelectedStoreCode,
  getSelectedStoreId,
} from "./shop-store";
import { decodeTokenExp, getCustomerSession, saveCustomerSession, clearCustomerSession } from "./shop-customer";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T | null;

type Config = {
  pickupEnabled: boolean;
  deliveryEnabled: boolean;
  deliveryFee: number;
  deliveryFeeText: string;
  minOrder: number;
  serviceAreaNote: string;
  prepEtaMinutes: number;
  walletEnabled: boolean;
};

type QuoteSnapshot = {
  lines: { itemName: string; variantLabel: string | null; quantity: number; lineTotal: string; options?: { optionValueName: string }[] }[];
  subtotal: string;
  deliveryFee: string;
  total: string;
};

let config: Config = {
  pickupEnabled: true,
  deliveryEnabled: false,
  deliveryFee: 0,
  deliveryFeeText: "0.00",
  minOrder: 0,
  serviceAreaNote: "",
  prepEtaMinutes: 0,
  walletEnabled: true,
};
let isV2 = false;
let v2StoreCode = "";
let quotedSnapshot: QuoteSnapshot | null = null;
let channel: "sms" | "email" = "sms";
let otpId: string | null = null;
let checkoutToken: string | null = null;
let verifiedDest = "";
let geo: { lat: number; lng: number; accuracy?: number } | null = null;

const DRAFT_KEY = "shareat_checkout_draft_v1";

function customerBackend(): "v1" | "v2" {
  return isV2 ? "v2" : "v1";
}

function saveDraft() {
  try {
    sessionStorage.setItem(
      DRAFT_KEY,
      JSON.stringify({
        channel,
        checkoutToken,
        verifiedDest,
        name: ($("checkout-name") as HTMLInputElement | null)?.value || "",
        contact: ($("checkout-contact") as HTMLInputElement | null)?.value || "",
        fulfillment: fulfillmentType(),
        address: ($("checkout-address-line") as HTMLInputElement | null)?.value || "",
        addressNotes: ($("checkout-address-notes") as HTMLInputElement | null)?.value || "",
        phone: ($("checkout-phone") as HTMLInputElement | null)?.value || "",
        payment: paymentMethod(),
        notes: ($("checkout-notes") as HTMLTextAreaElement | null)?.value || "",
      })
    );
  } catch {}
}

function restoreDraft() {
  let draft: any = null;
  try {
    const raw = sessionStorage.getItem(DRAFT_KEY);
    draft = raw ? JSON.parse(raw) : null;
  } catch {
    draft = null;
  }
  if (!draft) return;

  if (draft.channel === "sms" || draft.channel === "email") channel = draft.channel;
  const set = (id: string, value: any) => {
    const el = $(id) as HTMLInputElement | HTMLTextAreaElement | null;
    if (el && typeof value === "string" && value) el.value = value;
  };
  set("checkout-name", draft.name);
  set("checkout-contact", draft.contact);
  set("checkout-address-line", draft.address);
  set("checkout-address-notes", draft.addressNotes);
  set("checkout-phone", draft.phone);
  set("checkout-notes", draft.notes);
  if (draft.fulfillment === "delivery") {
    const r = document.querySelector('input[name="fulfillment"][value="delivery"]') as HTMLInputElement | null;
    if (r) r.checked = true;
  }
  if (draft.payment === "wallet") {
    const r = document.querySelector('input[name="payment"][value="wallet"]') as HTMLInputElement | null;
    if (r) r.checked = true;
  }

  const exp = typeof draft.checkoutToken === "string" ? decodeTokenExp(draft.checkoutToken) : null;
  if (exp && Date.now() < exp) {
    checkoutToken = draft.checkoutToken;
    verifiedDest = draft.verifiedDest || "";
    $("checkout-otp-block")?.classList.add("hidden");
    $("checkout-send-code")?.classList.add("hidden");
    $("checkout-channel-toggle")?.classList.add("hidden");
    const v = $("checkout-verified");
    if (v) {
      v.textContent = `✓ Verified: ${verifiedDest}`;
      v.classList.remove("hidden");
    }
  }
}

function restoreCustomerSession(): boolean {
  const saved = getCustomerSession(customerBackend());
  if (!saved) return false;
  channel = "sms";
  checkoutToken = saved.sessionToken;
  verifiedDest = saved.phone;
  const nameInput = $("checkout-name") as HTMLInputElement | null;
  if (nameInput && !nameInput.value) nameInput.value = saved.name;
  const contactInput = $("checkout-contact") as HTMLInputElement | null;
  if (contactInput) contactInput.value = saved.phone;
  $("checkout-otp-block")?.classList.add("hidden");
  $("checkout-send-code")?.classList.add("hidden");
  $("checkout-channel-toggle")?.classList.add("hidden");
  const v = $("checkout-verified");
  if (v) {
    v.textContent = `✓ Verified: ${verifiedDest}`;
    v.classList.remove("hidden");
  }
  const r = $("checkout-returning");
  const rn = $("checkout-returning-name");
  if (rn) rn.textContent = saved.name ? `, ${saved.name}` : "";
  r?.classList.remove("hidden");
  return true;
}

function notYou() {
  clearCustomerSession(customerBackend());
  const nameInput = $("checkout-name") as HTMLInputElement | null;
  if (nameInput) nameInput.value = "";
  $("checkout-returning")?.classList.add("hidden");
  resetVerification();
  applyChannelToUI();
}

function applyChannelToUI() {
  const input = $("checkout-contact") as HTMLInputElement | null;
  const label = $("checkout-contact-label");
  const toggle = $("checkout-channel-toggle");
  const phoneBlock = $("checkout-phone-block");
  if (channel === "sms") {
    if (input) { input.type = "tel"; input.inputMode = "tel"; input.autocomplete = "tel"; input.placeholder = "09xx xxx xxxx"; }
    if (label) label.textContent = "Verify your mobile number";
    if (toggle) toggle.textContent = "Verify by email instead";
    phoneBlock?.classList.add("hidden");
  } else {
    if (input) { input.type = "email"; input.inputMode = "email"; input.autocomplete = "email"; input.placeholder = "you@email.com"; }
    if (label) label.textContent = "Verify your email";
    if (toggle) toggle.textContent = "Verify by mobile number instead";
    phoneBlock?.classList.remove("hidden");
  }
}

function toggleChannel() {
  channel = channel === "sms" ? "email" : "sms";
  const input = $("checkout-contact") as HTMLInputElement | null;
  if (input) input.value = "";
  resetVerification();
  applyChannelToUI();
}

function setStatus(msg: string, kind: "info" | "error" | "success" = "info") {
  const s = $("checkout-status");
  if (!s) return;
  s.textContent = msg;
  s.dataset.kind = kind;
  s.classList.toggle("hidden", !msg);
}

function fulfillmentType(): "pickup" | "delivery" {
  return (document.querySelector('input[name="fulfillment"]:checked') as HTMLInputElement)?.value === "delivery"
    ? "delivery"
    : "pickup";
}
function paymentMethod(): "wallet" | "cod" {
  const val = (document.querySelector('input[name="payment"]:checked') as HTMLInputElement)?.value;
  if (val === "wallet" && (!isV2 || config.walletEnabled)) return "wallet";
  return "cod";
}

function deliveryFeeCents(): bigint {
  return fulfillmentType() === "delivery" ? toCentavos(config.deliveryFeeText || config.deliveryFee) : 0n;
}

function shownTotalCentavos(): bigint {
  if (quotedSnapshot) return toCentavos(quotedSnapshot.total);
  return cartTotalCentavos(getCart().items, fulfillmentType() === "delivery" ? (config.deliveryFeeText || config.deliveryFee) : "0.00");
}

function renderSummary() {
  const list = $("checkout-summary");
  if (!list) return;
  list.innerHTML = "";

  if (quotedSnapshot) {
    for (const line of quotedSnapshot.lines) {
      const d = document.createElement("div");
      d.className = "flex justify-between gap-3 border-b border-line py-2.5 text-sm";
      const left = document.createElement("div");
      left.className = "min-w-0";
      const title = document.createElement("div");
      title.className = "font-medium text-ink";
      title.textContent = `${line.quantity}× ${line.variantLabel ? `${line.itemName} (${line.variantLabel})` : line.itemName}`;
      left.appendChild(title);
      const opts = (line.options || []).map((o) => o.optionValueName).join(", ");
      if (opts) {
        const sub = document.createElement("div");
        sub.className = "text-xs text-ink-soft";
        sub.textContent = opts;
        left.appendChild(sub);
      }
      const price = document.createElement("div");
      price.className = "price whitespace-nowrap text-brand";
      price.textContent = formatPesoCentavos(toCentavos(line.lineTotal));
      d.appendChild(left);
      d.appendChild(price);
      list.appendChild(d);
    }
    const subCents = toCentavos(quotedSnapshot.subtotal);
    const feeCents = toCentavos(quotedSnapshot.deliveryFee);
    const totalCents = toCentavos(quotedSnapshot.total);
    const subEl = $("checkout-subtotal");
    const feeRow = $("checkout-fee-row");
    const feeEl = $("checkout-fee");
    const totalEl = $("checkout-total");
    if (subEl) subEl.textContent = formatPesoCentavos(subCents);
    if (feeRow) feeRow.classList.toggle("hidden", feeCents <= 0n);
    if (feeEl) feeEl.textContent = formatPesoCentavos(feeCents);
    if (totalEl) totalEl.textContent = formatPesoCentavos(totalCents);
    return;
  }

  const cart = getCart();
  for (const it of cart.items) {
    const mods = it.modifiers.map((m) => m.valueName).join(", ");
    let lineCents = toCentavos(it.unitPriceText ?? it.unitPrice);
    for (const m of it.modifiers) lineCents += toCentavos(m.priceDeltaText ?? m.priceDelta);
    lineCents *= BigInt(Math.max(0, Math.trunc(it.qty)));

    const d = document.createElement("div");
    d.className = "flex justify-between gap-3 border-b border-line py-2.5 text-sm";
    const left = document.createElement("div");
    left.className = "min-w-0";
    const nameEl = document.createElement("div");
    nameEl.className = "font-medium text-ink";
    nameEl.textContent = `${it.qty}× ${it.name}`;
    left.appendChild(nameEl);
    if (mods) {
      const modsEl = document.createElement("div");
      modsEl.className = "text-xs text-ink-soft";
      modsEl.textContent = mods;
      left.appendChild(modsEl);
    }
    const priceEl = document.createElement("div");
    priceEl.className = "price whitespace-nowrap text-brand";
    priceEl.textContent = formatPesoCentavos(lineCents);
    d.appendChild(left);
    d.appendChild(priceEl);
    list.appendChild(d);
  }
  const subCents = cartSubtotalCents();
  const feeCents = deliveryFeeCents();
  const subEl = $("checkout-subtotal");
  const feeRow = $("checkout-fee-row");
  const feeEl = $("checkout-fee");
  const totalEl = $("checkout-total");
  if (subEl) subEl.textContent = formatPesoCentavos(subCents);
  if (feeRow) feeRow.classList.toggle("hidden", feeCents <= 0n);
  if (feeEl) feeEl.textContent = formatPesoCentavos(feeCents);
  if (totalEl) totalEl.textContent = formatPesoCentavos(subCents + feeCents);
}

function resetVerification() {
  checkoutToken = null;
  otpId = null;
  verifiedDest = "";
  stopResendCooldown();
  $("checkout-otp-block")?.classList.add("hidden");
  $("checkout-verified")?.classList.add("hidden");
  $("checkout-returning")?.classList.add("hidden");
  $("checkout-send-code")?.classList.remove("hidden");
  $("checkout-channel-toggle")?.classList.remove("hidden");
  updatePlaceEnabled();
  saveDraft();
}

function updatePlaceEnabled() {
  const btn = $("checkout-place") as HTMLButtonElement | null;
  if (!btn) return;
  const hasItems = getCart().items.length > 0;
  btn.disabled = !checkoutToken || !hasItems;
}

function normalizePhForDisplay(raw: string): string {
  return raw.replace(/[^\d+]/g, "");
}

function canonicalDest(raw: string): string {
  if (channel === "sms") {
    let d = raw.replace(/\D/g, "");
    if (d.startsWith("63")) d = d.slice(2);
    else if (d.startsWith("0")) d = d.slice(1);
    return /^9\d{9}$/.test(d) ? `+63${d}` : "";
  }
  return raw.trim().toLowerCase();
}

function handleContactInput() {
  const input = $("checkout-contact") as HTMLInputElement | null;
  if (checkoutToken && canonicalDest(input?.value || "") === verifiedDest) return;
  resetVerification();
}

const GLOBE_DITO_PREFIXES = new Set([
  "904", "905", "906", "915", "916", "917", "926", "927", "935", "936", "937",
  "945", "955", "956", "957", "958", "959", "965", "966", "967", "975", "976",
  "977", "978", "979", "995", "996", "997",
  "991", "992", "993", "994",
]);

function isGlobeOrDitoNumber(digits: string): boolean {
  let d = digits.replace(/\D/g, "");
  if (d.startsWith("63")) d = d.slice(2);
  else if (d.startsWith("0")) d = d.slice(1);
  return GLOBE_DITO_PREFIXES.has(d.slice(0, 3));
}

const DEFAULT_RESEND_COOLDOWN_MS = 120000;
let resendCooldownTimer: number | null = null;

function stopResendCooldown() {
  if (resendCooldownTimer != null) {
    clearInterval(resendCooldownTimer);
    resendCooldownTimer = null;
  }
}

function startResendCooldown(ms: number) {
  const btn = $("checkout-resend") as HTMLButtonElement | null;
  if (!btn) return;
  stopResendCooldown();
  const endsAt = Date.now() + Math.max(0, ms);
  const tick = () => {
    const remaining = endsAt - Date.now();
    if (remaining <= 0) {
      btn.disabled = false;
      btn.textContent = "Resend code";
      stopResendCooldown();
      return;
    }
    const secs = Math.ceil(remaining / 1000);
    btn.disabled = true;
    btn.textContent = `Resend code in ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`;
  };
  tick();
  resendCooldownTimer = window.setInterval(tick, 1000);
}

// OTP always stays on v1 storefront-otp-send / storefront-otp-verify (WO-9b #8).
async function sendCode() {
  const contact = ($("checkout-contact") as HTMLInputElement | null)?.value?.trim() || "";
  const name = ($("checkout-name") as HTMLInputElement | null)?.value?.trim() || "";
  const payload: any = { channel };
  if (channel === "sms") {
    const digits = normalizePhForDisplay(contact);
    if (!/^(\+?63|0)9\d{9}$/.test(digits)) {
      setStatus("Enter a valid mobile number (e.g. 09xx xxx xxxx).", "error");
      return;
    }
    if (!isGlobeOrDitoNumber(digits)) {
      setStatus("SMS codes currently only work for Globe or DITO numbers. Please verify by email instead.", "error");
      return;
    }
    payload.phone = contact;
    if (name) payload.name = name;
  } else {
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(contact)) {
      setStatus("Enter a valid email address.", "error");
      return;
    }
    payload.email = contact;
  }
  setStatus(channel === "sms" ? "Sending your code via SMS…" : "Sending your code…");
  try {
    const res = await appCheckedFetch("/api/storefront-otp-send", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 429 && typeof data.retryAfterMs === "number") {
      startResendCooldown(data.retryAfterMs);
    }
    if (!res.ok || !data.ok) throw new Error(data.error || `Failed (${res.status})`);
    otpId = data.otpId;
    if (data.debugCode) console.log("[OTP debug]", data.debugCode);
    $("checkout-otp-block")?.classList.remove("hidden");
    $("checkout-send-code")?.classList.add("hidden");
    setStatus("We sent you a 6-digit code.", "success");
    startResendCooldown(typeof data.resendCooldownMs === "number" ? data.resendCooldownMs : DEFAULT_RESEND_COOLDOWN_MS);
  } catch (e: any) {
    setStatus(e?.message || "Could not send the code.", "error");
  }
}

async function verifyCode() {
  const code = ($("checkout-otp") as HTMLInputElement | null)?.value?.trim() || "";
  const contact = ($("checkout-contact") as HTMLInputElement | null)?.value?.trim() || "";
  if (!code) {
    setStatus("Enter the 6-digit code.", "error");
    return;
  }
  setStatus("Verifying…");
  try {
    const payload: any = { channel, otpId, code };
    if (channel === "sms") payload.phone = contact;
    else payload.email = contact;
    const res = await appCheckedFetch("/api/storefront-otp-verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw new Error(data.error || `Failed (${res.status})`);
    checkoutToken = data.checkoutToken;
    verifiedDest = data.dest;
    $("checkout-otp-block")?.classList.add("hidden");
    $("checkout-channel-toggle")?.classList.add("hidden");
    const v = $("checkout-verified");
    if (v) {
      v.textContent = `✓ Verified: ${verifiedDest}`;
      v.classList.remove("hidden");
    }
    setStatus("", "info");
    updatePlaceEnabled();
    saveDraft();
  } catch (e: any) {
    setStatus(e?.message || "Could not verify the code.", "error");
  }
}

function captureLocation() {
  const out = $("checkout-geo");
  const btn = $("checkout-locate") as HTMLButtonElement | null;
  const showErr = (msg: string) => {
    if (out) {
      out.textContent = msg;
      out.className = "mt-2 text-sm font-semibold text-brand-deep";
      out.classList.remove("hidden");
    }
  };
  if (!navigator.geolocation) {
    showErr("Location isn't available on this device — please type your address.");
    return;
  }
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Getting your location…";
  }
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      geo = { lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: Math.round(pos.coords.accuracy) };
      if (out) {
        out.textContent = `✓ Location pinned (±${geo.accuracy}m) · `;
        const link = document.createElement("a");
        link.href = `https://www.google.com/maps?q=${geo.lat},${geo.lng}`;
        link.target = "_blank";
        link.rel = "noopener";
        link.className = "underline underline-offset-2";
        link.textContent = "view on map";
        out.appendChild(link);
        out.className = "mt-2 text-sm font-semibold text-open";
        out.classList.remove("hidden");
      }
      if (btn) {
        btn.disabled = false;
        btn.textContent = "Update my location";
      }
    },
    (err) => {
      showErr(
        err.code === err.PERMISSION_DENIED
          ? "Location permission denied — you can still type your address."
          : "Couldn't get your location — please type your address."
      );
      if (btn) {
        btn.disabled = false;
        btn.textContent = "Use my current location";
      }
    },
    { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
  );
}

async function placeOrder() {
  const btn = $("checkout-place") as HTMLButtonElement | null;
  if (!btn || btn.disabled) return;
  const name = ($("checkout-name") as HTMLInputElement | null)?.value?.trim() || "";
  if (!name) {
    setStatus("Please enter your name.", "error");
    return;
  }
  const ftype = fulfillmentType();
  const address = ($("checkout-address-line") as HTMLInputElement | null)?.value?.trim() || "";
  const addressNotes = ($("checkout-address-notes") as HTMLInputElement | null)?.value?.trim() || "";
  if (ftype === "delivery" && !address) {
    setStatus("Please enter your delivery address.", "error");
    return;
  }
  const phone = channel === "email" ? ($("checkout-phone") as HTMLInputElement | null)?.value?.trim() || "" : "";
  if (channel === "email" && !phone) {
    setStatus("Please enter your mobile number.", "error");
    return;
  }
  const phoneForSession = channel === "sms" ? verifiedDest : phone;
  const saveInfo = ($("checkout-save-info") as HTMLInputElement | null)?.checked ?? false;
  const notes = ($("checkout-notes") as HTMLTextAreaElement | null)?.value?.trim() || "";
  const storeId = getSelectedStoreId();
  if (!storeId) {
    setStatus("Please choose a branch first.", "error");
    window.location.href = "/shop";
    return;
  }

  btn.disabled = true;
  setStatus("Placing your order…");

  try {
    if (isV2) {
      const base = siteApiBase();
      const cart = getCart();
      // Guard: never post a v1 cart to v2.
      if (cart.backend === "v1" || (cart.storeId && cart.storeId !== storeId)) {
        clearCart();
        clearSelectedStoreId();
        window.location.href = "/shop";
        return;
      }
      const payload = buildV2OrderPayload({
        storeCode: v2StoreCode || storeId,
        checkoutToken: checkoutToken || "",
        name,
        phone: channel === "email" ? phone : "",
        email: channel === "email" ? verifiedDest : "",
        fulfilment: ftype,
        address,
        addressNotes,
        notes,
        geoLat: ftype === "delivery" ? (geo?.lat ?? null) : null,
        geoLng: ftype === "delivery" ? (geo?.lng ?? null) : null,
        payMethod: paymentMethod(),
        items: cart.items,
        totalCentavos: shownTotalCentavos(),
      });
      const res = await fetch(`${base}/api/site/order`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "omit",
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 409 && data?.quote) {
        // Show the new quote and require a second press. Nothing is placed without it.
        quotedSnapshot = data.quote as QuoteSnapshot;
        renderSummary();
        setStatus(data.error || "Prices changed. Please check your new total.", "error");
        btn.disabled = false;
        return;
      }
      if (!res.ok) {
        if (res.status === 401) resetVerification();
        throw new Error(data.error || `Failed (${res.status})`);
      }
      if (!data.ok) throw new Error(data.error || "Could not place your order.");

      clearCart();
      quotedSnapshot = null;
      try {
        sessionStorage.removeItem(DRAFT_KEY);
      } catch {}
      if (data.sessionToken && phoneForSession && saveInfo) {
        saveCustomerSession(data.sessionToken, name, phoneForSession, "v2");
      } else if (!saveInfo) {
        clearCustomerSession("v2");
      }
      // Never follow redirectUrl on a v2 order.
      window.location.href = `/shop/order?orderId=${encodeURIComponent(data.orderId)}&token=${encodeURIComponent(data.publicToken)}&storeId=${encodeURIComponent(storeId)}`;
      return;
    }

    const items = getCart().items.map((it) => ({
      productId: it.productId,
      variantId: it.variantId,
      qty: it.qty,
      modifiers: it.modifiers.map((m) => ({ groupId: m.groupId, valueId: m.valueId })),
      note: it.note || "",
    }));
    const body: any = {
      storeId,
      checkoutToken,
      name,
      fulfillment: { type: ftype, address, addressNotes, geo: ftype === "delivery" ? geo : null },
      payment: { method: paymentMethod() },
      notes,
      items,
      saveInfo,
    };
    if (channel === "email") {
      body.email = verifiedDest;
      if (phone) body.phone = phone;
    }

    const res = await appCheckedFetch("/api/storefront-order", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (res.status === 401) resetVerification();
      throw new Error(data.error || `Failed (${res.status})`);
    }
    if (!data.ok) throw new Error(data.error || "Could not place your order.");
    clearCart();
    try {
      sessionStorage.removeItem(DRAFT_KEY);
    } catch {}
    if (data.sessionToken && phoneForSession) saveCustomerSession(data.sessionToken, name, phoneForSession, "v1");
    else if (!saveInfo) clearCustomerSession("v1");
    if (data.redirectUrl) {
      window.location.href = data.redirectUrl;
    } else {
      window.location.href = `/shop/order?orderId=${encodeURIComponent(data.orderId)}&token=${encodeURIComponent(data.publicToken)}&storeId=${encodeURIComponent(storeId)}`;
    }
  } catch (e: any) {
    // Dropped connection or refusal: keep cart AND keep the same checkoutToken so retrying finds the order already placed.
    setStatus(e?.message || "Could not place your order.", "error");
    btn.disabled = false;
  }
}

function applyConfigToUI() {
  const pickupRadio = document.querySelector('input[name="fulfillment"][value="pickup"]') as HTMLInputElement | null;
  const deliveryRadio = document.querySelector('input[name="fulfillment"][value="delivery"]') as HTMLInputElement | null;
  const deliveryLabel = $("fulfillment-delivery-label");
  if (deliveryLabel) deliveryLabel.classList.toggle("hidden", !config.deliveryEnabled);
  if (!config.deliveryEnabled && deliveryRadio) {
    deliveryRadio.disabled = true;
    if (deliveryRadio.checked && pickupRadio) pickupRadio.checked = true;
  }
  if (!config.pickupEnabled && pickupRadio && deliveryRadio && config.deliveryEnabled) {
    deliveryRadio.checked = true;
  }
  const walletLabel = $("payment-wallet-label");
  const walletRadio = document.querySelector('input[name="payment"][value="wallet"]') as HTMLInputElement | null;
  const codRadio = document.querySelector('input[name="payment"][value="cod"]') as HTMLInputElement | null;
  if (isV2 && !config.walletEnabled) {
    walletLabel?.classList.add("hidden");
    if (walletRadio) {
      walletRadio.disabled = true;
      if (walletRadio.checked && codRadio) codRadio.checked = true;
    }
  } else {
    walletLabel?.classList.remove("hidden");
    if (walletRadio) walletRadio.disabled = false;
  }

  if (isV2) {
    const notesLabel = $("checkout-notes-label");
    if (notesLabel) {
      notesLabel.textContent = "Notes for the kitchen ";
      const opt = document.createElement("span");
      opt.className = "font-normal text-ink-soft";
      opt.textContent = "(optional)";
      notesLabel.appendChild(opt);
    }
    const notesHint = $("checkout-notes-hint");
    if (notesHint) {
      notesHint.textContent = "Food only. Address and phone have their own boxes.";
      notesHint.classList.remove("hidden");
    }
    const notesArea = $("checkout-notes") as HTMLTextAreaElement | null;
    if (notesArea) notesArea.placeholder = "Food only. Address and phone have their own boxes.";
  }

  const note = $("checkout-service-note");
  if (note && config.serviceAreaNote) {
    note.textContent = config.serviceAreaNote;
    note.classList.remove("hidden");
  }
  const prepEta = $("checkout-prep-eta");
  if (prepEta) {
    if (config.prepEtaMinutes > 0) {
      prepEta.textContent = `Ready in about ${config.prepEtaMinutes} min`;
      prepEta.classList.remove("hidden");
    } else {
      prepEta.classList.add("hidden");
    }
  }
  toggleAddress();
}

function toggleAddress() {
  quotedSnapshot = null;
  $("checkout-address")?.classList.toggle("hidden", fulfillmentType() !== "delivery");
  renderSummary();
}

async function init() {
  try {
    getAppCheckInstance();
  } catch {}

  const cart = getCart();
  if (cart.items.length === 0) {
    $("checkout-empty")?.classList.remove("hidden");
    $("checkout-main")?.classList.add("hidden");
    return;
  }

  const storeId = getSelectedStoreId();
  if (!storeId) {
    window.location.href = "/shop";
    return;
  }

  // Re-check cross-backend staleness when opening checkout directly.
  const branches = readEmbeddedBranches();
  const v2Res = await fetchV2StoresRaw(false);
  const stale = isCrossBackendStale({
    selectedStoreId: storeId,
    storedBackend: getSelectedStoreBackend(),
    cartBackend: cart.backend ?? null,
    cartHasItems: cart.items.length > 0,
    cartStoreId: cart.storeId ?? null,
    v2Stores: v2Res.stores,
    v2Failed: v2Res.failed,
    branches,
  });
  if (stale) {
    clearCart();
    clearSelectedStoreId();
    window.location.href = "/shop";
    return;
  }

  isV2 = isV2StoreId(storeId);
  v2StoreCode = getSelectedStoreCode() || v2Res.stores.find((s) => s.storeId === storeId)?.code || "";

  restoreDraft();
  if (!checkoutToken) restoreCustomerSession();
  applyChannelToUI();
  $("checkout-channel-toggle")?.addEventListener("click", toggleChannel);
  $("checkout-not-you")?.addEventListener("click", notYou);
  $("checkout-contact")?.addEventListener("input", handleContactInput);
  $("checkout-send-code")?.addEventListener("click", sendCode);
  $("checkout-resend")?.addEventListener("click", sendCode);
  $("checkout-verify")?.addEventListener("click", verifyCode);
  $("checkout-locate")?.addEventListener("click", captureLocation);
  $("checkout-place")?.addEventListener("click", placeOrder);
  document.querySelectorAll<HTMLInputElement>('input[name="fulfillment"]').forEach((r) => r.addEventListener("change", toggleAddress));
  document.querySelectorAll<HTMLInputElement>('input[name="payment"]').forEach((r) => r.addEventListener("change", renderSummary));
  ["checkout-name", "checkout-contact", "checkout-address-line", "checkout-address-notes", "checkout-phone", "checkout-notes"].forEach(
    (id) => $(id)?.addEventListener("input", saveDraft)
  );
  document.querySelectorAll<HTMLInputElement>('input[name="fulfillment"], input[name="payment"]').forEach((r) =>
    r.addEventListener("change", saveDraft)
  );

  renderSummary();
  updatePlaceEnabled();

  try {
    if (isV2) {
      const base = siteApiBase();
      const ref = v2StoreCode || storeId;
      const res = await fetch(`${base}/api/site/menu?store=${encodeURIComponent(ref)}`, { credentials: "omit" });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok && data.open && data.config) {
        if (typeof data.storeCode === "string" && data.storeCode) v2StoreCode = data.storeCode;
        config = {
          ...config,
          pickupEnabled: data.config.pickupEnabled === true,
          deliveryEnabled: data.config.deliveryEnabled === true,
          deliveryFeeText: String(data.config.deliveryFee ?? "0.00"),
          deliveryFee: Number(data.config.deliveryFee ?? 0) || 0,
          minOrder: Number(data.config.minOrder ?? 0) || 0,
          serviceAreaNote: String(data.config.serviceAreaNote ?? ""),
          prepEtaMinutes: Number(data.config.prepEtaMinutes ?? 0) || 0,
          walletEnabled: data.config.walletEnabled === true,
        };
        applyConfigToUI();
      } else if (data && data.open === false) {
        setStatus("Online ordering is currently closed.", "error");
      }
    } else {
      const res = await publicFetch(`/api/storefront-catalog?storeId=${encodeURIComponent(storeId)}`);
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok && data.open && data.config) {
        config = {
          ...config,
          ...data.config,
          deliveryFeeText: String(data.config.deliveryFee ?? "0.00"),
          walletEnabled: true,
        };
        applyConfigToUI();
      } else if (data && data.open === false) {
        setStatus("Online ordering is currently closed.", "error");
      }
    }
  } catch {
    /* keep defaults */
  }
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
else init();
