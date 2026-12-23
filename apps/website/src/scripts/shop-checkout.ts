// Storefront checkout: fulfillment + payment choice, OTP-verified contact, and
// order placement. The server recomputes all money — values here are display only.

import { appCheckedFetch, getAppCheckInstance, publicFetch } from "../lib/firebase-client";
import { cartSubtotal, clearCart, getCart, peso } from "./shop-cart";
import { getSelectedStoreId } from "./shop-store";
import { decodeTokenExp, getCustomerSession, saveCustomerSession, clearCustomerSession } from "./shop-customer";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T | null;

type Config = {
  pickupEnabled: boolean;
  deliveryEnabled: boolean;
  deliveryFee: number;
  minOrder: number;
  serviceAreaNote: string;
  prepEtaMinutes: number;
};

let config: Config = { pickupEnabled: true, deliveryEnabled: false, deliveryFee: 0, minOrder: 0, serviceAreaNote: "", prepEtaMinutes: 0 };
// SMS is the default OTP channel (it also doubles as the rider contact
// number — see placeOrder, which resolves the verified phone straight from
// an SMS-channel checkoutToken). Email is a fallback for anyone who'd rather
// not receive an SMS; verifying by email still requires a separate mobile
// number below, since a phone is always mandatory server-side.
let channel: "sms" | "email" = "sms";
let otpId: string | null = null;
let checkoutToken: string | null = null;
let verifiedDest = "";
let geo: { lat: number; lng: number; accuracy?: number } | null = null;

// The cart itself already survives a refresh (shop-cart.ts, localStorage).
// What didn't was everything on THIS page: typed name/address/notes and the
// OTP-verification state, both plain in-memory vars — a refresh mid-checkout
// silently wiped them and forced the customer to start over. Draft is kept in
// sessionStorage (cleared when the tab closes, unlike localStorage) since it
// holds a short-lived verification token that already expires server-side in
// 15 minutes — see CHECKOUT_TOKEN's `exp` in functions/index.js.
const DRAFT_KEY = "shareat_checkout_draft_v1";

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
  } catch {
    /* storage full / disabled — draft just won't survive a refresh */
  }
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

  // Only restore the verified state if the token isn't already expired —
  // otherwise leave the customer to verify fresh instead of showing a
  // "✓ Verified" that placeOrder would just reject a moment later.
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

// "Save my info" restore: a saved session grants exactly what a normal
// checkoutToken grants (placeOrder can't tell the two apart, by design — see
// functions/index.js placeOrder), so restoring it just feeds the same
// "already verified" UI path a fresh OTP verify would. Storage lives in
// shop-customer.ts, shared with shop-orders.ts.
function restoreCustomerSession(): boolean {
  const saved = getCustomerSession();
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
  clearCustomerSession();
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
  return (document.querySelector('input[name="payment"]:checked') as HTMLInputElement)?.value === "wallet"
    ? "wallet"
    : "cod";
}

function deliveryFee(): number {
  return fulfillmentType() === "delivery" ? config.deliveryFee : 0;
}

function renderSummary() {
  const list = $("checkout-summary");
  if (!list) return;
  const cart = getCart();
  list.innerHTML = "";
  for (const it of cart.items) {
    const mods = it.modifiers.map((m) => m.valueName).join(", ");
    list.appendChild(
      (() => {
        const d = document.createElement("div");
        d.className = "flex justify-between gap-3 border-b border-line py-2.5 text-sm";
        d.innerHTML = `<div class="min-w-0"><div class="font-medium text-ink">${it.qty}× ${it.name}</div>${
          mods ? `<div class="text-xs text-ink-soft">${mods}</div>` : ""
        }</div><div class="price whitespace-nowrap text-brand">${peso((it.unitPrice + it.modifiersTotal) * it.qty)}</div>`;
        return d;
      })()
    );
  }
  const sub = cartSubtotal();
  const fee = deliveryFee();
  const subEl = $("checkout-subtotal");
  const feeRow = $("checkout-fee-row");
  const feeEl = $("checkout-fee");
  const totalEl = $("checkout-total");
  if (subEl) subEl.textContent = peso(sub);
  if (feeRow) feeRow.classList.toggle("hidden", fee <= 0);
  if (feeEl) feeEl.textContent = peso(fee);
  if (totalEl) totalEl.textContent = peso(sub + fee);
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

// Same canonical form the server settles on (+63XXXXXXXXXX for phone, a
// trimmed lowercase string for email) — lets us tell "still the same
// destination, just re-typed/re-pasted" apart from "actually a different
// number/email", independent of formatting (spaces, casing, 0-vs-+63…).
function canonicalDest(raw: string): string {
  if (channel === "sms") {
    let d = raw.replace(/\D/g, "");
    if (d.startsWith("63")) d = d.slice(2);
    else if (d.startsWith("0")) d = d.slice(1);
    return /^9\d{9}$/.test(d) ? `+63${d}` : "";
  }
  return raw.trim().toLowerCase();
}

// A returning customer whose contact was auto-filled and auto-verified
// (restoreCustomerSession) will often reflexively re-type or re-paste their
// own already-correct number — that shouldn't cost them their free pass.
// Only drop verification when the edit actually resolves to a DIFFERENT
// destination than the one that's verified, not on every keystroke. (A slow
// character-by-character retype from scratch will still show as briefly
// unverified mid-edit — only a paste/autofill of the complete, unchanged
// value is guaranteed to survive untouched.)
function handleContactInput() {
  const input = $("checkout-contact") as HTMLInputElement | null;
  if (checkoutToken && canonicalDest(input?.value || "") === verifiedDest) return;
  resetVerification();
}

// TEMPORARY — mirrors GLOBE_DITO_PREFIXES in functions/index.js exactly (keep
// both in sync if that list ever changes). Client-side copy is purely to
// skip a round trip for an obviously-blocked number; the server check is the
// real enforcement. See the comment there for why (UniSMS doesn't support
// Smart/TNT/Sun right now) and the number-portability caveat.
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

// Resend cooldown countdown on the "Resend code" button. The server is the
// real enforcement (sendOtp's 2-minute-per-destination check) — this is
// purely cosmetic, seeded from resendCooldownMs on a successful send or
// retryAfterMs on a 429, so it can't drift far from what the server actually
// enforces.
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
    // Personalizes the SMS ("Hello Juan, your OTP is..."); server falls
    // back to a generic greeting when this is blank.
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
      // Sync the countdown to the server's real answer even though this
      // particular attempt failed — most likely to happen via the resend
      // button if the client's own countdown drifted.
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
        const link = `https://www.google.com/maps?q=${geo.lat},${geo.lng}`;
        out.innerHTML = `✓ Location pinned (±${geo.accuracy}m) · <a href="${link}" target="_blank" rel="noopener" class="underline underline-offset-2">view on map</a>`;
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
  // When verified via SMS, the contact number itself is the verified phone
  // (resolved server-side from the checkout token) — no separate field
  // needed. Only the email-verification path requires the extra mobile
  // number input, since a phone is always mandatory server-side.
  const phone = channel === "email" ? ($("checkout-phone") as HTMLInputElement | null)?.value?.trim() || "" : "";
  if (channel === "email" && !phone) {
    setStatus("Please enter your mobile number.", "error");
    return;
  }
  // The phone a saved session gets keyed by, regardless of which channel
  // verified this checkout — see functions/index.js placeOrder.
  const phoneForSession = channel === "sms" ? verifiedDest : phone;
  const saveInfo = ($("checkout-save-info") as HTMLInputElement | null)?.checked ?? false;

  const items = getCart().items.map((it) => ({
    productId: it.productId,
    variantId: it.variantId,
    qty: it.qty,
    modifiers: it.modifiers.map((m) => ({ groupId: m.groupId, valueId: m.valueId })),
    note: it.note || "",
  }));

  btn.disabled = true;
  setStatus("Placing your order…");
  try {
    const notes = ($("checkout-notes") as HTMLTextAreaElement | null)?.value?.trim() || "";
    const storeId = getSelectedStoreId();
    if (!storeId) {
      setStatus("Please choose a branch first.", "error");
      btn.disabled = false;
      window.location.href = "/shop";
      return;
    }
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
    // The verified destination (phone or email) comes from the checkout
    // token server-side. When verified by email we also pass the separate
    // required mobile number so we (or the rider) can reach the customer.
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
      // A stale-but-not-yet-client-expired token (server clock, a `jti`
      // already consumed, etc.) reads as verified here but placeOrder
      // rejects it — drop back to unverified instead of leaving a dead
      // "✓ Verified" on screen that would just fail again.
      if (res.status === 401) resetVerification();
      throw new Error(data.error || `Failed (${res.status})`);
    }
    if (!data.ok) throw new Error(data.error || "Could not place your order.");
    clearCart();
    try {
      sessionStorage.removeItem(DRAFT_KEY);
    } catch {
      /* ignore */
    }
    if (data.sessionToken && phoneForSession) saveCustomerSession(data.sessionToken, name, phoneForSession);
    else if (!saveInfo) clearCustomerSession(); // explicit "don't remember me" this time cancels a prior save too
    if (data.redirectUrl) {
      window.location.href = data.redirectUrl;
    } else {
      window.location.href = `/shop/order?orderId=${encodeURIComponent(data.orderId)}&token=${encodeURIComponent(data.publicToken)}&storeId=${encodeURIComponent(storeId)}`;
    }
  } catch (e: any) {
    setStatus(e?.message || "Could not place your order.", "error");
    btn.disabled = false;
  }
}

function applyConfigToUI() {
  // Fulfillment options.
  const pickupRadio = document.querySelector('input[name="fulfillment"][value="pickup"]') as HTMLInputElement | null;
  const deliveryRadio = document.querySelector('input[name="fulfillment"][value="delivery"]') as HTMLInputElement | null;
  const deliveryLabel = $("fulfillment-delivery-label");
  if (deliveryLabel) deliveryLabel.classList.toggle("hidden", !config.deliveryEnabled);
  if (!config.deliveryEnabled && deliveryRadio) deliveryRadio.disabled = true;
  if (!config.pickupEnabled && pickupRadio && deliveryRadio && config.deliveryEnabled) {
    deliveryRadio.checked = true;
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
  $("checkout-address")?.classList.toggle("hidden", fulfillmentType() !== "delivery");
  renderSummary();
}

async function init() {
  try {
    getAppCheckInstance();
  } catch {
    /* env not set */
  }

  if (getCart().items.length === 0) {
    $("checkout-empty")?.classList.remove("hidden");
    $("checkout-main")?.classList.add("hidden");
    return;
  }

  // A branch must be chosen (it drives pricing + delivery area). If somehow
  // missing, send them back to the shop to pick one.
  if (!getSelectedStoreId()) {
    window.location.href = "/shop";
    return;
  }

  restoreDraft();
  // A this-tab draft (just verified, mid-checkout) always wins over a saved
  // cross-visit session — only fall back to the saved session when nothing
  // in this tab is already verified.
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

  // Load config (fee, modes) + revalidate the store is open.
  try {
    const sid = getSelectedStoreId();
    const res = await publicFetch(`/api/storefront-catalog${sid ? `?storeId=${encodeURIComponent(sid)}` : ""}`);
    const data = await res.json().catch(() => ({}));
    if (res.ok && data.ok && data.open && data.config) {
      config = { ...config, ...data.config };
      applyConfigToUI();
    } else if (data && data.open === false) {
      setStatus("Online ordering is currently closed.", "error");
    }
  } catch {
    /* keep defaults */
  }
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
else init();
