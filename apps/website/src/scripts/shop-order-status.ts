// Storefront order confirmation: poll the order status by its public token.

import { appCheckedFetch, getAppCheckInstance } from "../lib/firebase-client";
import { peso } from "./shop-cart";
import QRCode from "qrcode";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T | null;

type PaymentQr = { payload: string; name: string; provider: string } | null;
type OrderLine = { name: string; qty: number; unitPrice: number; lineTotal: number; modifiers: string[] };
type OrderDetails = {
  name: string | null;
  phone: string | null;
  address: string | null;
  addressNotes: string | null;
  fulfillmentType: string | null;
  lines: OrderLine[];
  subtotal: number;
  deliveryFee: number;
  grandTotal: number;
  paid: boolean;
  paymentMethod: string | null;
  status: string;
};

// The last payload we actually drew to the canvas. The poll runs every 6s;
// redrawing a canvas that often while someone is trying to scan it is a real
// usability problem, so we only re-render when the payload changes.
let lastRenderedQrPayload: string | null = null;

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

let timer: number | null = null;

function setUI(status: string, paid: boolean, receiptNumber: string | null) {
  const title = $("order-status-title");
  const sub = $("order-status-sub");
  if (title) title.textContent = STATUS_TEXT[status] || "Order status";
  if (sub) {
    const bits: string[] = [];
    if (paid) bits.push("Paid");
    if (receiptNumber) bits.push(`Receipt ${receiptNumber}`);
    sub.textContent = bits.join(" · ");
    sub.classList.toggle("hidden", bits.length === 0);
  }
  if (["completed", "cancelled", "rejected", "expired"].includes(status) && timer) {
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

async function renderPaymentQr(qr: PaymentQr) {
  const button = $("order-pay-button");
  const nameEl = $("order-pay-qr-name");

  // Null means paid, terminal, or no QR flagged for this branch — the server
  // decided, the client just obeys: hide the button and close the modal if
  // it was open (stale QR isn't payable anymore).
  if (!qr || !qr.payload) {
    lastRenderedQrPayload = null;
    button?.classList.add("hidden");
    closePayModal();
    return;
  }

  if (nameEl) nameEl.textContent = qr.name || "";
  button?.classList.remove("hidden");

  // Only redraw the canvas when the payload actually changed — the poll runs
  // every 6s and redrawing a QR someone is mid-scan on is a real usability
  // problem.
  if (qr.payload === lastRenderedQrPayload) return;

  const canvas = $("order-pay-qr") as HTMLCanvasElement | null;
  if (!canvas) return;
  try {
    await QRCode.toCanvas(canvas, qr.payload, { errorCorrectionLevel: "M", margin: 2, width: 220 });
    lastRenderedQrPayload = qr.payload;
  } catch {
    // A broken QR must not break the rest of the status display.
    lastRenderedQrPayload = null;
    button?.classList.add("hidden");
    closePayModal();
  }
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
      const mods = line.modifiers.join(", ");
      const row = document.createElement("div");
      row.className = "flex justify-between gap-3";
      row.innerHTML = `<div class="min-w-0"><div class="text-ink">${line.qty}× ${line.name}</div>${
        mods ? `<div class="text-xs text-ink-soft">${mods}</div>` : ""
      }</div><div class="price whitespace-nowrap text-brand">${peso(line.lineTotal)}</div>`;
      items.appendChild(row);
    }
  }

  const subtotal = $("order-detail-subtotal");
  if (subtotal) subtotal.textContent = peso(d.subtotal);
  const feeRow = $("order-detail-fee-row");
  const fee = $("order-detail-fee");
  feeRow?.classList.toggle("hidden", !(d.deliveryFee > 0));
  if (fee) fee.textContent = peso(d.deliveryFee);
  const total = $("order-detail-total");
  if (total) total.textContent = peso(d.grandTotal);

  const paymentStatus = $("order-detail-payment-status");
  if (paymentStatus) {
    paymentStatus.textContent = paymentStatusText(d);
    paymentStatus.className = `mt-4 rounded-xl px-3 py-2 text-sm font-semibold ${d.paid ? "bg-open-wash text-open" : "bg-sand text-ink-soft"}`;
  }
}

async function poll() {
  if (!orderId || !token) return;
  try {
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
  try {
    getAppCheckInstance();
  } catch {
    /* env not set */
  }
  if (!orderId || !token) {
    const t = $("order-status-title");
    if (t) t.textContent = "We couldn't find that order.";
    return;
  }
  $("order-pay-button")?.addEventListener("click", openPayModal);
  $("order-pay-modal-close")?.addEventListener("click", closePayModal);
  // Backdrop click closes it too — but only when the click lands on the
  // backdrop itself, not when it bubbles up from the card inside it.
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
