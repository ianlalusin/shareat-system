// Which backend serves a branch, and the call to it. NOT WIRED YET: only the tests use this file;
// the shop pages still call v1 directly (T-778 WO-9b wires them).
import { appCheckedFetch, publicFetch } from "./firebase-lazy";

export type Backend = "v1" | "v2" | "unavailable";
export interface SiteBranch {
  storeCode?: string | null;
}

export const SITE_API_TIMING = { listTimeoutMs: 8000 };
export const SITE_UNAVAILABLE = "The shop is unavailable for now.";

const RAW_SITE_API_BASE = typeof import.meta !== "undefined" && import.meta.env ? import.meta.env.PUBLIC_SITE_API_BASE : undefined;
const BASE = String(RAW_SITE_API_BASE ?? "").trim().replace(/\/+$/, "");

// v2 route name -> today's v1 path, where the two differ. Null: v1 has no such call.
const V1_PATHS: Record<string, string | null> = {
  stores: "storefront-stores",
  menu: "storefront-catalog",
  order: "storefront-order",
  "order-status": "storefront-order-status",
  "my-orders": "storefront-customer-orders",
  quote: null,
  packages: null,
};
// These carry no App Check today (see publicFetch in firebase-client.ts).
const V1_PUBLIC = new Set(["stores", "menu"]);

const norm = (code: string) => code.trim().toLowerCase();

async function fetchLiveCodes(): Promise<Set<string>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SITE_API_TIMING.listTimeoutMs);
  try {
    const res = await fetch(`${BASE}/api/site/stores`, { credentials: "omit", signal: controller.signal });
    if (!res.ok) throw new Error(`stores ${res.status}`);
    const body = await res.json();
    if (body?.ok !== true || !Array.isArray(body.stores)) throw new Error("stores: unexpected answer");
    return new Set<string>(
      body.stores.map((s: { code?: unknown }) => {
        if (typeof s?.code !== "string") throw new Error("stores: unexpected answer");
        return norm(s.code);
      }),
    );
  } finally {
    clearTimeout(timer);
  }
}

let liveCodes: Promise<Set<string>> | null = null;

/** One load per page, shared by every branch; a failed load is not kept. */
function loadLiveCodes(): Promise<Set<string>> {
  liveCodes ??= fetchLiveCodes().catch((err) => {
    liveCodes = null;
    throw err;
  });
  return liveCodes;
}

export async function backendFor(branch: SiteBranch): Promise<Backend> {
  const code = norm(branch.storeCode ?? "");
  if (!code || !BASE) return "v1";
  try {
    return (await loadLiveCodes()).has(code) ? "v2" : "v1";
  } catch {
    return "unavailable";
  }
}

/** True only when `branch` is still served by v1. "unavailable" counts as not wired (WO-9c). */
export async function isWired(branch: SiteBranch, _area: "reserve" | "chat"): Promise<boolean> {
  return (await backendFor(branch)) === "v1";
}

/** `name` is the v2 route ("menu", "order-status", ...), with its query if any. */
export async function siteFetch(branch: SiteBranch, name: string, init: RequestInit = {}): Promise<Response> {
  const backend = await backendFor(branch);
  if (backend === "unavailable") throw new Error(SITE_UNAVAILABLE);
  if (backend === "v2") return fetch(`${BASE}/api/site/${name}`, { ...init, credentials: "omit" });

  const [route = "", query] = name.split("?");
  const path = route in V1_PATHS ? V1_PATHS[route] : route;
  if (!path) throw new Error(`There is no v1 call for "${route}".`);
  const url = `/api/${path}${query === undefined ? "" : `?${query}`}`;
  return V1_PUBLIC.has(route) ? publicFetch(url, init) : appCheckedFetch(url, init);
}
