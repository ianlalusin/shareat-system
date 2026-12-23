// Browser-side constants and display math for the Christmas set reservation form.
// The server (functions/set-reservation.js) re-checks everything and decides the
// real prices; tests/set-reserve.client.test.mjs keeps these values from drifting.
// After the promo (24 Dec 2026) change SERVICE_DATES / BOOKING_CLOSES_MS or switch the form off.

export const SET_BRANCHES = {
  lipa: { label: "SharEat Lipa", town: "Lipa City", sets: [1, 2, 3, 4, 5] },
  malvar: { label: "SharEat Malvar", town: "Malvar", sets: [1, 2, 3] },
} as const;
export type SetBranch = keyof typeof SET_BRANCHES;

// Display only; the branch's POS price is what is charged.
export const SET_PRICES: Record<number, number> = { 1: 1111, 2: 2222, 3: 3333, 4: 4444, 5: 5555 };

export const SERVICE_DATES = ["2026-12-20", "2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24"];
export const HOUR_MIN = 10;
export const HOUR_MAX = 22;
export const FREE_DELIVERY_MIN = 3333;
export const MAX_QTY = 5;
// 15 Dec 2026 23:59:59.999 Philippine time (UTC+8)
export const BOOKING_CLOSES_MS = Date.UTC(2026, 11, 15, 15, 59, 59, 999);

export const EARLY_BIRD_TEXT: Record<number, string> = {
  1: "Free +250g pork",
  2: "Free +250g pork",
  3: "Free +250g pork and +250g beef",
  4: "Free +250g pork and +250g beef",
  5: "Free +250g pork and +250g beef",
};

// The server (storefront-otp-send) allows one code per destination every 2 minutes.
export const OTP_RESEND_COOLDOWN_MS = 2 * 60 * 1000;

/** "1:45" for 105000 ms. Rounds up, so the bar never reads 0:00 while a wait remains. */
export function formatCountdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

// Mirrors GLOBE_DITO_PREFIXES in functions/index.js (a test keeps them identical). Texted codes only
// work for Globe and DITO today; every other network must verify by email. The server is the real check.
export const GLOBE_DITO_PREFIXES = new Set([
  "904", "905", "906", "915", "916", "917", "926", "927", "935", "936", "937",
  "945", "955", "956", "957", "958", "959", "965", "966", "967", "975", "976",
  "977", "978", "979", "995", "996", "997",
  "991", "992", "993", "994",
]);

/** PH local digits: "+63 917 123 4567" and "63917..." both become "0917...". */
export function normalizePhone(raw: string): string {
  let d = String(raw || "").replace(/\D/g, "");
  if (d.startsWith("63")) d = "0" + d.slice(2);
  return d;
}

/** A full PH mobile number: 11 digits starting "09". */
export function isCompletePhone(raw: string): boolean {
  return /^09\d{9}$/.test(normalizePhone(raw));
}

export function isGlobeOrDito(raw: string): boolean {
  return isCompletePhone(raw) && GLOBE_DITO_PREFIXES.has(normalizePhone(raw).slice(1, 4));
}

export type SetItem = { set: number; qty: number };

export function hourLabel(h: number): string {
  const suffix = h >= 12 ? "PM" : "AM";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:00 ${suffix}`;
}

export function reservationsOpen(nowMs: number): boolean {
  return nowMs <= BOOKING_CLOSES_MS;
}

export function computeTotals(
  items: SetItem[],
  fulfillment: "pickup" | "delivery",
  inTown: boolean,
): { subtotal: number; freeDelivery: boolean; feeTbd: boolean } {
  const subtotal = items.reduce((sum, i) => sum + (i.qty > 0 ? SET_PRICES[i.set] * i.qty : 0), 0);
  const freeDelivery = fulfillment === "delivery" && inTown && subtotal >= FREE_DELIVERY_MIN;
  return { subtotal, freeDelivery, feeTbd: fulfillment === "delivery" && !freeDelivery };
}
