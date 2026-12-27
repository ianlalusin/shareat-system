// src/lib/site-api.ts with the real firebase-client behind it; only the Firebase SDK is stubbed.
import test from "node:test";
import assert from "node:assert/strict";
import * as esbuild from "esbuild";
import { fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));

async function bundle(base) {
  const built = await esbuild.build({
    entryPoints: [path.resolve(here, "../src/lib/site-api.ts")],
    bundle: true,
    write: false,
    format: "esm",
    platform: "neutral",
    logLevel: "silent",
    define: { "import.meta.env": JSON.stringify(base === undefined ? {} : { PUBLIC_SITE_API_BASE: base }) },
    plugins: [
      {
        name: "stub-firebase",
        setup(b) {
          b.onResolve({ filter: /^firebase\// }, (a) => ({ path: a.path, namespace: "stub" }));
          b.onLoad({ filter: /.*/, namespace: "stub" }, (a) => ({
            contents:
              a.path === "firebase/app-check"
                ? "export const initializeAppCheck = () => ({});" +
                  "export class ReCaptchaV3Provider { constructor() {} }" +
                  "export const getToken = (...x) => globalThis.__getToken(...x);"
                : "export const initializeApp = () => ({}); export const getApps = () => [];",
            loader: "js",
          }));
        },
      },
    ],
  });
  return built.outputFiles[0].text;
}

const BASE = "https://order.example.test";
const SOURCES = { set: await bundle(`${BASE}/`), unset: await bundle(undefined), empty: await bundle("") };
let instance = 0;
// A fresh module per test is a fresh page load.
const page = (kind = "set") =>
  import("data:text/javascript;base64," + Buffer.from(`${SOURCES[kind]}\n//page ${++instance}`, "utf8").toString("base64"));

const LIPA = { storeCode: "LIPA" };
const MALVAR = { storeCode: "MALVAR" };
const V1_ONLY = { storeCode: "" };

let tokenCalls = 0;
test.beforeEach(() => {
  tokenCalls = 0;
  globalThis.__getToken = async () => {
    tokenCalls += 1;
    return { token: "app-check-token" };
  };
});

const json = (body, status = 200) => ({ status, ok: status < 400, json: async () => body });
const LIST = { ok: true, stores: [{ code: "LIPA" }] };

// `list` answers the v2 stores call; every other call answers 200.
function fakeFetch(list = () => json(LIST)) {
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url, init, headers: { ...(init.headers || {}) } });
    return url.endsWith("/api/site/stores") ? list(init) : json({ ok: true });
  };
  return calls;
}
const listCalls = (calls) => calls.filter((c) => c.url === `${BASE}/api/site/stores`);

test("backendFor picks v2 only for a listed branch, ignoring upper and lower case", async () => {
  const api = await page();
  fakeFetch(() => json({ ok: true, stores: [{ code: "Lipa" }] }));
  assert.equal(await api.backendFor({ storeCode: "liPA" }), "v2");
  assert.equal(await api.backendFor(MALVAR), "v1");
});

test("an empty store list leaves a coded branch on v1", async () => {
  const api = await page();
  fakeFetch(() => json({ ok: true, stores: [] }));
  assert.equal(await api.backendFor(LIPA), "v1");
});

test("no PUBLIC_SITE_API_BASE: every branch is v1 and no v2 call is made", async () => {
  for (const kind of ["unset", "empty"]) {
    const api = await page(kind);
    const calls = fakeFetch();
    assert.equal(await api.backendFor(LIPA), "v1", kind);
    await api.siteFetch(LIPA, "menu");
    assert.deepEqual(calls.map((c) => c.url), ["/api/storefront-catalog"], kind);
  }
});

test("a branch with an empty code never waits for the v2 list", async () => {
  const api = await page();
  const calls = fakeFetch(() => new Promise(() => {}));
  for (const branch of [V1_ONLY, {}, { storeCode: null }, { storeCode: "  " }]) {
    assert.equal(await api.backendFor(branch), "v1");
  }
  assert.equal(calls.length, 0);
});

test("the list is fetched once per page load for several branches", async () => {
  const api = await page();
  const calls = fakeFetch();
  assert.deepEqual(await Promise.all([api.backendFor(LIPA), api.backendFor(MALVAR)]), ["v2", "v1"]);
  assert.equal(await api.backendFor(LIPA), "v2");
  assert.equal(listCalls(calls).length, 1);
});

test("the list failing never sends a v2 branch to v1", async () => {
  const failures = {
    "network error": () => Promise.reject(new TypeError("Failed to fetch")),
    "server error": () => json({ ok: false }, 500),
    "rate limited": () => json({ ok: false }, 429),
    "not JSON": () => ({ status: 200, ok: true, json: async () => JSON.parse("<html>") }),
    "ok false": () => json({ ok: false, stores: [] }),
    "no stores": () => json({ ok: true }),
    "a store without a code": () => json({ ok: true, stores: [{ name: "Lipa" }] }),
  };
  for (const [name, list] of Object.entries(failures)) {
    const api = await page();
    const calls = fakeFetch(list);
    assert.equal(await api.backendFor(LIPA), "unavailable", name);
    await assert.rejects(api.siteFetch(LIPA, "order", { method: "POST" }), /unavailable for now/, name);
    assert.ok(calls.every((c) => c.url === `${BASE}/api/site/stores`), `${name}: ${calls.map((c) => c.url)}`);
  }
});

test("a failed list is not kept: the next ask tries again", async () => {
  const api = await page();
  let up = false;
  const calls = fakeFetch(() => (up ? json(LIST) : json({ ok: false }, 500)));
  assert.equal(await api.backendFor(LIPA), "unavailable");
  up = true;
  assert.equal(await api.backendFor(LIPA), "v2");
  assert.equal(listCalls(calls).length, 2);
});

test("a hung list call ends at the limit (8 seconds in production)", async () => {
  const api = await page();
  assert.equal(api.SITE_API_TIMING.listTimeoutMs, 8000);
  api.SITE_API_TIMING.listTimeoutMs = 40;
  fakeFetch(
    (init) => new Promise((_resolve, reject) => init.signal.addEventListener("abort", () => reject(new Error("aborted")))),
  );
  const t0 = Date.now();
  assert.equal(await api.backendFor(LIPA), "unavailable");
  const waited = Date.now() - t0;
  assert.ok(waited >= 35 && waited < 2000, `waited ${waited} ms`);
});

test("v2 calls go to /api/site/<name> with no App Check and no cookies", async () => {
  const api = await page();
  const calls = fakeFetch();
  const headers = { "Content-Type": "application/json" };
  await api.siteFetch(LIPA, "order-status", { method: "POST", headers, body: '{"token":"t"}', credentials: "include" });
  await api.siteFetch(LIPA, "menu?store=LIPA");
  assert.deepEqual(
    calls.map((c) => c.url),
    [`${BASE}/api/site/stores`, `${BASE}/api/site/order-status`, `${BASE}/api/site/menu?store=LIPA`],
  );
  for (const c of calls) {
    assert.equal(c.init.credentials, "omit", c.url);
    assert.equal("X-Firebase-AppCheck" in c.headers, false, c.url);
  }
  assert.deepEqual([calls[1].init.method, calls[1].init.body, calls[1].headers], ["POST", '{"token":"t"}', headers]);
  assert.equal(tokenCalls, 0);
});

test("v1 calls keep today's same-origin paths and App Check", async () => {
  const api = await page();
  const calls = fakeFetch();
  const names = ["stores", "menu?storeId=abc", "order", "order-status", "my-orders", "reserve"];
  for (const name of names) await api.siteFetch(MALVAR, name, { method: "POST" });
  const v1 = calls.filter((c) => !c.url.startsWith(BASE));
  assert.deepEqual(
    v1.map((c) => [c.url, c.headers["X-Firebase-AppCheck"] ?? null]),
    [
      ["/api/storefront-stores", null],
      ["/api/storefront-catalog?storeId=abc", null],
      ["/api/storefront-order", "app-check-token"],
      ["/api/storefront-order-status", "app-check-token"],
      ["/api/storefront-customer-orders", "app-check-token"],
      ["/api/reserve", "app-check-token"],
    ],
  );
  assert.ok(v1.every((c) => c.init.credentials === undefined));
});

test("v1 has no quote or package call: asking for one is refused, not guessed", async () => {
  const api = await page();
  const calls = fakeFetch();
  for (const name of ["quote", "packages?store=x"]) {
    await assert.rejects(api.siteFetch(V1_ONLY, name), /no v1 call/);
  }
  assert.equal(calls.length, 0);
});
