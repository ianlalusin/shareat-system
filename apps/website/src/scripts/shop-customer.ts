// Optional "save my info" account: a 30-day proof that a phone was verified,
// kept in localStorage (survives across visits, unlike checkout's per-tab
// sessionStorage draft). It's the same shape as a normal 15-minute
// checkoutToken minted by verifyOtp — placeOrder can't tell the two apart by
// design (see functions/index.js placeOrder) — just longer-lived. Shared
// between shop-checkout.ts (mints/restores it) and shop-orders.ts (reads it
// to fetch order history) so both stay in sync on the storage shape.

export const CUSTOMER_KEY = "shareat_customer_v1";
export const CUSTOMER_KEY_V2 = "shareat_customer_v2";

export type CustomerBackend = "v1" | "v2";
export type CustomerSession = { sessionToken: string; name: string; phone: string };

const keyFor = (backend: CustomerBackend) => (backend === "v2" ? CUSTOMER_KEY_V2 : CUSTOMER_KEY);

export function decodeTokenExp(token: string): number | null {
  try {
    const body = token.split(".")[0] || "";
    const json = atob(body.replace(/-/g, "+").replace(/_/g, "/"));
    const payload = JSON.parse(json);
    return typeof payload?.exp === "number" ? payload.exp : null;
  } catch {
    return null;
  }
}

export function saveCustomerSession(sessionToken: string, name: string, phone: string, backend: CustomerBackend = "v1") {
  try {
    localStorage.setItem(keyFor(backend), JSON.stringify({ sessionToken, name, phone }));
  } catch {
    /* storage full / disabled — just won't be remembered next visit */
  }
}

export function clearCustomerSession(backend: CustomerBackend = "v1") {
  try {
    localStorage.removeItem(keyFor(backend));
  } catch {
    /* ignore */
  }
}

// Returns the saved session, or null if there isn't one or it's expired
// (an expired entry is cleared as a side effect).
export function getCustomerSession(backend: CustomerBackend = "v1"): CustomerSession | null {
  let saved: any = null;
  try {
    const raw = localStorage.getItem(keyFor(backend));
    saved = raw ? JSON.parse(raw) : null;
  } catch {
    saved = null;
  }
  if (!saved?.sessionToken) return null;
  const exp = decodeTokenExp(saved.sessionToken);
  if (!exp || Date.now() >= exp) {
    clearCustomerSession(backend);
    return null;
  }
  return { sessionToken: saved.sessionToken, name: saved.name || "", phone: saved.phone || "" };
}
