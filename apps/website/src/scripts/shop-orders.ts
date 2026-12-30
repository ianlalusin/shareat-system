// My Orders: reads the saved customer session (shop-customer.ts) and lists
// past orders for the currently-selected branch only.

import { appCheckedFetch, getAppCheckInstance } from "../lib/firebase-client";
import { formatPesoCentavos, normalizeOrderStatus, toCentavos } from "../lib/shop-data";
import { isV2StoreId, siteApiBase } from "../lib/site-branches";
import { peso } from "./shop-cart";
import { getSelectedStoreId } from "./shop-store";
import { getCustomerSession, clearCustomerSession } from "./shop-customer";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T | null;

type OrderSummary = {
  orderId: string;
  publicToken?: string;
  status: string;
  grandTotal: number | string;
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

function renderOrders(orders: OrderSummary[], storeId: string, isV2: boolean) {
  const list = $("orders-list");
  if (!list) return;
  if (orders.length === 0) {
    show("orders-empty");
    return;
  }
  list.innerHTML = "";
  for (const o of orders) {
    const norm = normalizeOrderStatus(o.status, isV2);
    const date = o.createdAtMs ? new Date(o.createdAtMs).toLocaleDateString("en-PH", { month: "short", day: "numeric", year: "numeric" }) : "";
    const detailUrl = isV2
      ? `/shop/order?orderId=${encodeURIComponent(o.orderId)}&storeId=${encodeURIComponent(storeId)}`
      : `/shop/order?orderId=${encodeURIComponent(o.orderId)}&token=${encodeURIComponent(o.publicToken || "")}&storeId=${encodeURIComponent(storeId)}`;

    const card = document.createElement("div");
    card.className = "card p-4 md:p-5";

    const top = document.createElement("div");
    top.className = "flex items-start justify-between gap-3";

    const left = document.createElement("div");
    left.className = "min-w-0";

    const countRow = document.createElement("div");
    countRow.className = "font-semibold text-ink";
    countRow.textContent = `${o.lineCount} item${o.lineCount === 1 ? "" : "s"} · `;
    const priceSpan = document.createElement("span");
    priceSpan.className = "price text-brand";
    priceSpan.textContent = isV2 ? formatPesoCentavos(toCentavos(o.grandTotal)) : peso(Number(o.grandTotal) || 0);
    countRow.appendChild(priceSpan);

    const metaRow = document.createElement("div");
    metaRow.className = "mt-0.5 text-xs text-ink-soft";
    metaRow.textContent = `${date}${o.fulfillmentType ? ` · ${o.fulfillmentType === "delivery" ? "Delivery" : "Pickup"}` : ""}`;

    left.appendChild(countRow);
    left.appendChild(metaRow);

    const pill = document.createElement("span");
    pill.className = `pill ${STATUS_PILL[norm] || "pill-gold"}`;
    pill.textContent = STATUS_LABEL[norm] || norm;

    top.appendChild(left);
    top.appendChild(pill);

    const link = document.createElement("a");
    link.href = detailUrl;
    link.className = "btn btn-outline mt-3 min-h-11 w-full";
    link.textContent = "View my order";

    card.appendChild(top);
    card.appendChild(link);
    list.appendChild(card);
  }
  show("orders-list");
}

async function init() {
  const storeId = getSelectedStoreId();
  if (!storeId) {
    show("orders-signed-out");
    return;
  }
  const isV2 = isV2StoreId(storeId);
  if (!isV2) {
    try {
      getAppCheckInstance();
    } catch {}
  }

  const session = getCustomerSession(isV2 ? "v2" : "v1");
  if (!session) {
    show("orders-signed-out");
    return;
  }

  try {
    const res = isV2
      ? await fetch(`${siteApiBase()}/api/site/my-orders`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "omit",
          body: JSON.stringify({ sessionToken: session.sessionToken, store: storeId }),
        })
      : await appCheckedFetch("/api/storefront-customer-orders", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sessionToken: session.sessionToken, storeId }),
        });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) {
      clearCustomerSession(isV2 ? "v2" : "v1");
      show("orders-signed-out");
      return;
    }
    if (!res.ok || !data.ok) {
      show("orders-empty");
      return;
    }
    renderOrders(data.orders || [], storeId, isV2);
  } catch {
    show("orders-empty");
  }
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
else init();
