// My Orders: reads the saved customer session (shop-customer.ts) and lists
// past orders for the currently-selected branch only — see the scope note on
// getCustomerOrders in functions/index.js for why it's per-branch, not merged.

import { appCheckedFetch, getAppCheckInstance } from "../lib/firebase-client";
import { peso } from "./shop-cart";
import { getSelectedStoreId } from "./shop-store";
import { getCustomerSession, clearCustomerSession } from "./shop-customer";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T | null;

type OrderSummary = {
  orderId: string;
  publicToken: string;
  status: string;
  grandTotal: number;
  lineCount: number;
  createdAtMs: number | null;
  fulfillmentType: string | null;
};

const STATUS_LABEL: Record<string, string> = {
  pending_payment: "Waiting for payment",
  pending: "Received",
  accepted: "Accepted",
  preparing: "Preparing",
  ready: "Almost ready",
  ready_for_pickup: "Ready for pickup",
  out_for_delivery: "Out for delivery",
  completed: "Completed",
  cancelled: "Cancelled",
  rejected: "Declined",
  expired: "Expired",
};

// Pill colour per status: done = green, dead-end = quiet sand, in progress = gold.
const STATUS_PILL: Record<string, string> = {
  completed: "pill-open",
  cancelled: "pill-sand",
  rejected: "pill-sand",
  expired: "pill-sand",
};

function show(id: string) {
  ["orders-loading", "orders-empty", "orders-signed-out", "orders-list"].forEach((x) => $(x)?.classList.add("hidden"));
  $(id)?.classList.remove("hidden");
}

function renderOrders(orders: OrderSummary[], storeId: string) {
  const list = $("orders-list");
  if (!list) return;
  if (orders.length === 0) {
    show("orders-empty");
    return;
  }
  list.innerHTML = "";
  for (const o of orders) {
    const date = o.createdAtMs ? new Date(o.createdAtMs).toLocaleDateString("en-PH", { month: "short", day: "numeric", year: "numeric" }) : "";
    const detailUrl = `/shop/order?orderId=${encodeURIComponent(o.orderId)}&token=${encodeURIComponent(o.publicToken)}&storeId=${encodeURIComponent(storeId)}`;
    const card = document.createElement("div");
    card.className = "card p-4 md:p-5";
    card.innerHTML = `
      <div class="flex items-start justify-between gap-3">
        <div class="min-w-0">
          <div class="font-semibold text-ink">${o.lineCount} item${o.lineCount === 1 ? "" : "s"} · <span class="price text-brand">${peso(o.grandTotal)}</span></div>
          <div class="mt-0.5 text-xs text-ink-soft">${date}${o.fulfillmentType ? ` · ${o.fulfillmentType === "delivery" ? "Delivery" : "Pickup"}` : ""}</div>
        </div>
        <span class="pill ${STATUS_PILL[o.status] || "pill-gold"}">${STATUS_LABEL[o.status] || o.status}</span>
      </div>
      <a href="${detailUrl}" class="btn btn-outline mt-3 min-h-11 w-full">View my order</a>
    `;
    list.appendChild(card);
  }
  show("orders-list");
}

async function init() {
  try {
    getAppCheckInstance();
  } catch {
    /* env not set */
  }

  const session = getCustomerSession();
  if (!session) {
    show("orders-signed-out");
    return;
  }
  const storeId = getSelectedStoreId();
  if (!storeId) {
    show("orders-signed-out");
    return;
  }

  try {
    const res = await appCheckedFetch("/api/storefront-customer-orders", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionToken: session.sessionToken, storeId }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) {
      clearCustomerSession();
      show("orders-signed-out");
      return;
    }
    if (!res.ok || !data.ok) {
      show("orders-empty");
      return;
    }
    renderOrders(data.orders || [], storeId);
  } catch {
    show("orders-empty");
  }
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
else init();
