// Storefront order confirmation: poll the order status by its public token
// (or v2 saved session token via POST body, never in the API address).

import { appCheckedFetch, getAppCheckInstance } from "../lib/firebase-client";
import { createQrUrlKeeper, formatPesoCentavos, normalizeOrderStatus, toCentavos } from "../lib/shop-data";
import { findBranchForStore, isV2StoreId, readEmbeddedBranches, siteApiBase, telHref } from "../lib/site-branches";
import { peso } from "./shop-cart";
import { getCustomerSession } from "./shop-customer";
import { getSelectedStoreCode } from "./shop-store";
import QRCode from "qrcode";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T | null;

type PaymentQr = { payload: string; name: string; provider: string } | null;
type PaymentWallet = { name: string; number: string; qrUrl: string | null } | null;
type OrderLine = { name: string; qty: number; unitPrice: number | string; lineTotal: number | string; modifiers: string[] };
type OrderDetails = {
  name: string | null;
  phone: string | null;
  address: string | null;
  addressNotes: string | null;
  fulfillmentType: string | null;
  lines: OrderLine[];
  subtotal: number | string;
  deliveryFee: number | string;
  grandTotal: number | string;
  paid: boolean;
  paymentMethod: string | null;
  status: string;
};

let lastRenderedQrPayload: string | null = null;
const qrUrlKeeper = createQrUrlKeeper(100_000);
let latestFreshQrUrl: string | null = null;

const STATUS_TEXT: Record<string, string> = {
  pending_payment: "Waiting for your payment…",
  pending: "Order received! Waiting for the branch to accept it.",
  accepted: "Accepted — the branch is getting ready.",
  preparing: "Your order is being prepared.",
  ready: "Almost there — your order is nearly ready.",
  ready_for_pickup: "Ready for pickup!",
  out_for_delivery: "Out for delivery!",
  completed: "Completed. Thank you for ordering with SharEat!",
  cancelled: "This order was cancelled.",
  rejected: "Sorry, this order was declined.",
  expired: "This order expired before payment.",
};

const params = new URLSearchParams(location.search);
const orderId = params.get("orderId") || "";
const token = params.get("token") || "";
const storeId = params.get("storeId") || "";
const isV2 = isV2StoreId(storeId);

let timer: number | null = null;

function setUI(status: string, paid: boolean, receiptNumber: string | null) {
  const title = $("order-status-title");
  const sub = $("order-status-sub");
  const norm = normalizeOrderStatus(status, isV2);
  if (title) title.textContent = STATUS_TEXT[norm] || "Order status";
  if (sub) {
    const bits: string[] = [];
    if (paid) bits.push("Paid");
    if (receiptNumber) bits.push(`Receipt ${receiptNumber}`);
    sub.textContent = bits.join(" · ");
    sub.classList.toggle("hidden", bits.length === 0);
  }
  if (["completed", "cancelled", "rejected", "expired"].includes(norm) && timer) {
    clearInterval(timer);
    timer = null;
  }
}

function openPayModal() {
  $("order-pay-modal")?.classList.remove("hidden");
}

function closePayModal() {
  $("order-pay-modal")?.classList.add("hidden");
}

function renderBranchCallSentence(container: HTMLElement | null, contactPhone: string | null) {
  if (!container) return;
  container.textContent = "After you pay, send the reference number to the branch";
  const branches = readEmbeddedBranches();
  const branch = findBranchForStore(branches, storeId, getSelectedStoreCode());
  const phone = contactPhone || branch?.phone || null;
  const href = telHref(phone);
  if (phone && href) {
    container.appendChild(document.createTextNode(": "));
    const a = document.createElement("a");
    a.href = href;
    a.className = "font-semibold text-brand underline underline-offset-2";
    a.textContent = phone;
    container.appendChild(a);
  }
  container.appendChild(document.createTextNode("."));
}

async function renderPaymentQr(qr: PaymentQr) {
  const button = $("order-pay-button");
  const nameEl = $("order-pay-qr-name");
  const canvas = $("order-pay-qr") as HTMLCanvasElement | null;
  const img = $("order-pay-qr-img") as HTMLImageElement | null;
  const wrap = $("order-pay-qr-wrap");
  img?.classList.add("hidden");

  if (!qr || !qr.payload) {
    lastRenderedQrPayload = null;
    button?.classList.add("hidden");
    closePayModal();
    return;
  }

  if (nameEl) nameEl.textContent = qr.name || "";
  wrap?.classList.remove("hidden");
  canvas?.classList.remove("hidden");
  button?.classList.remove("hidden");

  if (qr.payload === lastRenderedQrPayload) return;
  if (!canvas) return;
  try {
    await QRCode.toCanvas(canvas, qr.payload, { errorCorrectionLevel: "M", margin: 2, width: 220 });
    lastRenderedQrPayload = qr.payload;
  } catch {
    lastRenderedQrPayload = null;
    button?.classList.add("hidden");
    closePayModal();
  }
}

function renderV2PaymentWallet(wallet: PaymentWallet, grandTotal: string | number, contactPhone: string | null) {
  const button = $("order-pay-button");
  const nameEl = $("order-pay-qr-name");
  const numEl = $("order-pay-wallet-number");
  const amtEl = $("order-pay-wallet-amount");
  const canvas = $("order-pay-qr") as HTMLCanvasElement | null;
  const img = $("order-pay-qr-img") as HTMLImageElement | null;
  const wrap = $("order-pay-qr-wrap");
  const noteEl = $("order-pay-note");

  canvas?.classList.add("hidden");

  if (!wallet) {
    qrUrlKeeper.reset();
    latestFreshQrUrl = null;
    img?.classList.add("hidden");
    wrap?.classList.add("hidden");
    button?.classList.add("hidden");
    closePayModal();
    return;
  }

  if (nameEl) nameEl.textContent = wallet.name || "";
  if (numEl) {
    numEl.textContent = wallet.number || "";
    numEl.classList.toggle("hidden", !wallet.number);
  }
  if (amtEl) {
    amtEl.textContent = `Amount to send: ${formatPesoCentavos(toCentavos(grandTotal))}`;
    amtEl.classList.remove("hidden");
  }
  renderBranchCallSentence(noteEl, contactPhone);

  latestFreshQrUrl = wallet.qrUrl || null;
  const chosenUrl = qrUrlKeeper.pick(wallet.qrUrl || null);
  if (img && chosenUrl) {
    if (img.getAttribute("src") !== chosenUrl) img.src = chosenUrl;
    img.classList.remove("hidden");
    wrap?.classList.remove("hidden");
  } else {
    img?.classList.add("hidden");
    wrap?.classList.add("hidden");
  }

  button?.classList.remove("hidden");
}

function paymentStatusText(d: OrderDetails): string {
  if (d.paymentMethod === "wallet") {
    return d.paid ? "✓ Paid via GCash / Maya" : "Waiting for GCash / Maya payment";
  }
  if (d.paid) return "✓ Paid";
  return `Pay on ${d.fulfillmentType === "delivery" ? "delivery" : "pickup"}`;
}

function renderOrderDetails(d: OrderDetails) {
  const root = $("order-details");
  if (!root) return;
  root.classList.remove("hidden");

  const name = $("order-detail-name");
  if (name) name.textContent = d.name || "—";
  const phone = $("order-detail-phone");
  if (phone) phone.textContent = d.phone || "—";

  const addressRow = $("order-detail-address-row");
  const address = $("order-detail-address");
  if (d.fulfillmentType === "delivery" && d.address) {
    if (address) address.textContent = d.addressNotes ? `${d.address} (${d.addressNotes})` : d.address;
    addressRow?.classList.remove("hidden");
  } else {
    addressRow?.classList.add("hidden");
  }

  const items = $("order-detail-items");
  if (items) {
    items.innerHTML = "";
    for (const line of d.lines) {
      const mods = (line.modifiers || []).join(", ");
      const row = document.createElement("div");
      row.className = "flex justify-between gap-3";
      const left = document.createElement("div");
      left.className = "min-w-0";
      const lTitle = document.createElement("div");
      lTitle.className = "text-ink";
      lTitle.textContent = `${line.qty}× ${line.name}`;
      left.appendChild(lTitle);
      if (mods) {
        const lMods = document.createElement("div");
        lMods.className = "text-xs text-ink-soft";
        lMods.textContent = mods;
        left.appendChild(lMods);
      }
      const lPrice = document.createElement("div");
      lPrice.className = "price whitespace-nowrap text-brand";
      lPrice.textContent = isV2 ? formatPesoCentavos(toCentavos(line.lineTotal)) : peso(Number(line.lineTotal) || 0);
      row.appendChild(left);
      row.appendChild(lPrice);
      items.appendChild(row);
    }
  }

  const subtotal = $("order-detail-subtotal");
  if (subtotal) subtotal.textContent = isV2 ? formatPesoCentavos(toCentavos(d.subtotal)) : peso(Number(d.subtotal) || 0);
  const feeRow = $("order-detail-fee-row");
  const fee = $("order-detail-fee");
  const feeCents = toCentavos(d.deliveryFee);
  feeRow?.classList.toggle("hidden", feeCents <= 0n);
  if (fee) fee.textContent = isV2 ? formatPesoCentavos(feeCents) : peso(Number(d.deliveryFee) || 0);
  const total = $("order-detail-total");
  if (total) total.textContent = isV2 ? formatPesoCentavos(toCentavos(d.grandTotal)) : peso(Number(d.grandTotal) || 0);

  const paymentStatus = $("order-detail-payment-status");
  if (paymentStatus) {
    paymentStatus.textContent = paymentStatusText(d);
    paymentStatus.className = `mt-4 rounded-xl px-3 py-2 text-sm font-semibold ${d.paid ? "bg-open-wash text-open" : "bg-sand text-ink-soft"}`;
  }
}

async function poll() {
  if (!orderId) return;
  try {
    if (isV2) {
      const session = !token ? getCustomerSession("v2") : null;
      if (!token && !session?.sessionToken) {
        const t = $("order-status-title");
        if (t) t.textContent = "We couldn't find that order.";
        return;
      }
      const base = siteApiBase();
      const body = token
        ? { orderId, token }
        : { orderId, sessionToken: session!.sessionToken };
      const res = await fetch(`${base}/api/site/order-status`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "omit",
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) {
        setUI(data.status, !!data.paid, data.receiptNumber || null);
        renderBranchCallSentence($("order-chat-v2-text"), data.contactPhone ?? null);
        $("order-chat-v2-note")?.classList.remove("hidden");
        renderV2PaymentWallet(data.paymentWallet || null, data.grandTotal ?? "0.00", data.contactPhone ?? null);
        renderOrderDetails({
          name: data.name ?? null,
          phone: data.phone ?? null,
          address: data.address ?? null,
          addressNotes: data.addressNotes ?? null,
          fulfillmentType: data.fulfillmentType ?? null,
          lines: Array.isArray(data.lines) ? data.lines : [],
          subtotal: data.subtotal ?? "0.00",
          deliveryFee: data.deliveryFee ?? "0.00",
          grandTotal: data.grandTotal ?? "0.00",
          paid: !!data.paid,
          paymentMethod: data.paymentMethod ?? null,
          status: data.status,
        });
      }
      return;
    }

    if (!token) return;
    const res = await appCheckedFetch(
      `/api/storefront-order-status?orderId=${encodeURIComponent(orderId)}&token=${encodeURIComponent(token)}${storeId ? `&storeId=${encodeURIComponent(storeId)}` : ""}`,
      { method: "GET" }
    );
    const data = await res.json().catch(() => ({}));
    if (res.ok && data.ok) {
      setUI(data.status, !!data.paid, data.receiptNumber || null);
      await renderPaymentQr(data.paymentQr || null);
      renderOrderDetails({
        name: data.name ?? null,
        phone: data.phone ?? null,
        address: data.address ?? null,
        addressNotes: data.addressNotes ?? null,
        fulfillmentType: data.fulfillmentType ?? null,
        lines: Array.isArray(data.lines) ? data.lines : [],
        subtotal: Number(data.subtotal) || 0,
        deliveryFee: Number(data.deliveryFee) || 0,
        grandTotal: Number(data.grandTotal) || 0,
        paid: !!data.paid,
        paymentMethod: data.paymentMethod ?? null,
        status: data.status,
      });
    }
  } catch {
    /* transient — keep polling */
  }
}

function init() {
  if (!isV2) {
    try {
      getAppCheckInstance();
    } catch {}
  } else {
    $("order-chat-root")?.classList.add("hidden");
    renderBranchCallSentence($("order-chat-v2-text"), null);
    $("order-chat-v2-note")?.classList.remove("hidden");
    const img = $("order-pay-qr-img") as HTMLImageElement | null;
    img?.addEventListener("error", () => {
      const replacement = qrUrlKeeper.markFailed(latestFreshQrUrl);
      if (replacement && img.getAttribute("src") !== replacement) {
        img.src = replacement;
      } else {
        img.classList.add("hidden");
      }
    });
  }

  const hasV2Session = isV2 && !!getCustomerSession("v2")?.sessionToken;
  if (!orderId || (!token && !hasV2Session)) {
    const t = $("order-status-title");
    if (t) t.textContent = "We couldn't find that order.";
    return;
  }

  $("order-pay-button")?.addEventListener("click", openPayModal);
  $("order-pay-modal-close")?.addEventListener("click", closePayModal);
  $("order-pay-modal")?.addEventListener("click", (e) => {
    if (e.target === e.currentTarget) closePayModal();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closePayModal();
  });

  poll();
  timer = window.setInterval(poll, 6000);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") poll();
  });
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
else init();
