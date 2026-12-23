/**
 * src/lib/firebase-client.ts: the App Check wait.
 *
 * When a blocker stops the reCAPTCHA script outright, Firebase's getToken()
 * never settles. The bounded wait is OPT-IN ({ boundedWaitMs }) and used only by
 * the general chat widget: it gives up after that many ms, sends no token (the
 * server's unverified path) and skips the wait for APP_CHECK_WAIT.backoffMs, or
 * until the late token arrives. Without the option (shop, checkout, OTP,
 * reservations, order chat) the behaviour is exactly the old one: wait.
 *
 * firebase-client.ts is bundled with esbuild; firebase/app and firebase/app-check
 * are replaced by stubs whose getToken is driven by globalThis.__getToken.
 * A fresh module instance per test resets the module-level skip flag.
 *
 * Run: node --test tests/firebase-client.client.test.mjs
 */

import test from "node:test";
import assert from "node:assert/strict";
import * as esbuild from "esbuild";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const CLIENT_TS = path.resolve(here, "../src/lib/firebase-client.ts");
const CHAT_TS = path.resolve(here, "../src/scripts/chat.ts");

const built = await esbuild.build({
  entryPoints: [CLIENT_TS],
  bundle: true,
  write: false,
  format: "esm",
  platform: "neutral",
  logLevel: "silent",
  define: { "import.meta.env": "{}" },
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
const SOURCE = built.outputFiles[0].text;
let instance = 0;
async function load() {
  return import(
    "data:text/javascript;base64," + Buffer.from(`${SOURCE}\n//instance ${++instance}`, "utf8").toString("base64")
  );
}
async function fresh({ backoffMs = 60000 } = {}) {
  const mod = await load();
  mod.APP_CHECK_WAIT.backoffMs = backoffMs;
  return mod;
}

// Records every fetch; answers with the statuses given, in order (default 200).
function fakeFetch(statuses = []) {
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url, headers: { ...(init.headers || {}) }, method: init.method });
    const status = statuses.length ? statuses.shift() : 200;
    return { status, ok: status < 400, json: async () => ({}) };
  };
  return calls;
}
const never = () => new Promise(() => {});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const BOUNDED = { boundedWaitMs: 40 };

test("the production backoff default is 60 s; chat.ts asks for a 5 s bounded wait", async () => {
  const mod = await load();
  assert.equal(mod.APP_CHECK_WAIT.backoffMs, 60000);
  assert.match(fs.readFileSync(CHAT_TS, "utf8"), /const CHAT_TOKEN_WAIT = \{ boundedWaitMs: 5000 \}/);
});

// ---------------------------------------------------------------------------
// Default path: exactly the old behaviour
// ---------------------------------------------------------------------------

test("default path (no option): waits for a slow token however long it takes", async () => {
  const mod = await fresh();
  globalThis.__getToken = async () => {
    await sleep(120);
    return { token: "slow-tok" };
  };
  const calls = fakeFetch();
  await mod.appCheckedFetch("/api/storefront-order-status", { method: "POST" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].headers["X-Firebase-AppCheck"], "slow-tok");
  assert.deepEqual(await mod.appCheckHeader(), { "X-Firebase-AppCheck": "slow-tok" });
});

test("default path never times out: a never-settling getToken keeps the request waiting", async () => {
  const mod = await fresh();
  globalThis.__getToken = never;
  const calls = fakeFetch();
  let done = false;
  mod.appCheckedFetch("/api/place-order", { method: "POST" }).then(() => (done = true));
  await sleep(150);
  assert.equal(done, false);
  assert.equal(calls.length, 0);
});

test("default path ignores the chat's skip flag", async () => {
  const mod = await fresh();
  globalThis.__getToken = never;
  fakeFetch();
  await mod.appCheckedFetch("/api/chat-poll", { method: "POST" }, BOUNDED); // sets the skip
  globalThis.__getToken = async () => ({ token: "tok-shop" });
  const calls = fakeFetch();
  await mod.appCheckedFetch("/api/place-order", { method: "POST" });
  assert.equal(calls[0].headers["X-Firebase-AppCheck"], "tok-shop");
});

// ---------------------------------------------------------------------------
// Bounded path (general chat widget)
// ---------------------------------------------------------------------------

test("bounded: a fast token is attached as X-Firebase-AppCheck", async () => {
  const mod = await fresh();
  const seen = [];
  globalThis.__getToken = async (_ac, force) => {
    seen.push(force);
    return { token: "tok-1" };
  };
  const calls = fakeFetch();
  const res = await mod.appCheckedFetch("/api/chat-send", { method: "POST", headers: { "Content-Type": "application/json" } }, BOUNDED);
  assert.equal(res.status, 200);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].headers["X-Firebase-AppCheck"], "tok-1");
  assert.equal(calls[0].headers["Content-Type"], "application/json");
  assert.deepEqual(seen, [false]);
});

test("bounded: getToken that never settles -> the request goes out with no token after the wait", async () => {
  const mod = await fresh();
  let tokenCalls = 0;
  globalThis.__getToken = () => {
    tokenCalls += 1;
    return never();
  };
  const calls = fakeFetch();
  const t0 = Date.now();
  const res = await mod.appCheckedFetch("/api/chat-poll", { method: "POST" }, BOUNDED);
  const waited = Date.now() - t0;
  assert.equal(res.status, 200);
  assert.equal(calls.length, 1);
  assert.equal("X-Firebase-AppCheck" in calls[0].headers, false);
  assert.ok(waited >= 35, `waited ${waited} ms`);
  assert.ok(waited < 1000, `waited ${waited} ms`);
  assert.equal(tokenCalls, 1);
});

test("bounded: after one timeout, later bounded calls inside the backoff skip the wait (and getToken)", async () => {
  const mod = await fresh({ backoffMs: 60000 });
  let tokenCalls = 0;
  globalThis.__getToken = () => {
    tokenCalls += 1;
    return never();
  };
  fakeFetch();
  await mod.appCheckedFetch("/api/chat-poll", { method: "POST" }, BOUNDED);
  const calls = fakeFetch([401, 200]); // the 401 retry must not wait again either
  const t0 = Date.now();
  await mod.appCheckedFetch("/api/chat-send", { method: "POST" }, BOUNDED);
  const waited = Date.now() - t0;
  assert.ok(waited < 25, `second call waited ${waited} ms`);
  assert.equal(tokenCalls, 1, "getToken not called again during the backoff");
  assert.equal(calls.length, 2);
  assert.ok(calls.every((c) => !("X-Firebase-AppCheck" in c.headers)));
  assert.deepEqual(await mod.appCheckHeader(false, BOUNDED), {});
});

test("bounded: a token that arrives late clears the skip, so the next call is verified at once", async () => {
  const mod = await fresh({ backoffMs: 60000 });
  let release;
  globalThis.__getToken = () => new Promise((r) => (release = () => r({ token: "late-tok" })));
  fakeFetch();
  await mod.appCheckedFetch("/api/chat-poll", { method: "POST" }, BOUNDED); // times out
  release();
  await sleep(5);
  globalThis.__getToken = async () => ({ token: "tok-after" });
  const calls = fakeFetch();
  await mod.appCheckedFetch("/api/chat-poll", { method: "POST" }, BOUNDED);
  assert.equal(calls[0].headers["X-Firebase-AppCheck"], "tok-after");
});

test("bounded: a late getToken FAILURE does not clear the skip", async () => {
  const mod = await fresh({ backoffMs: 60000 });
  let fail;
  globalThis.__getToken = () => new Promise((_r, j) => (fail = () => j(new Error("blocked"))));
  fakeFetch();
  await mod.appCheckedFetch("/api/chat-poll", { method: "POST" }, BOUNDED);
  fail();
  await sleep(5);
  let called = 0;
  globalThis.__getToken = async () => {
    called += 1;
    return { token: "x" };
  };
  assert.deepEqual(await mod.appCheckHeader(false, BOUNDED), {});
  assert.equal(called, 0);
});

test("bounded: once the backoff has passed, a token is tried again", async () => {
  const mod = await fresh({ backoffMs: 60 });
  globalThis.__getToken = never;
  fakeFetch();
  await mod.appCheckedFetch("/api/chat-poll", { method: "POST" }, BOUNDED);
  await sleep(80);
  globalThis.__getToken = async () => ({ token: "tok-2" });
  const calls = fakeFetch();
  await mod.appCheckedFetch("/api/chat-poll", { method: "POST" }, BOUNDED);
  assert.equal(calls[0].headers["X-Firebase-AppCheck"], "tok-2");
});

for (const opts of [undefined, BOUNDED]) {
  const label = opts ? "bounded" : "default";
  test(`${label} 401 retry: forces a fresh token; if the refresh fails the retry carries no header`, async () => {
    const mod = await fresh();
    const seen = [];
    globalThis.__getToken = async (_ac, force) => {
      seen.push(force);
      if (force) throw new Error("recaptcha blocked");
      return { token: "stale" };
    };
    const calls = fakeFetch([401, 200]);
    const res = await mod.appCheckedFetch("/api/chat-send", { method: "POST" }, opts);
    assert.equal(res.status, 200);
    assert.deepEqual(seen, [false, true], "forceRefresh semantics kept");
    assert.equal(calls[0].headers["X-Firebase-AppCheck"], "stale");
    assert.equal("X-Firebase-AppCheck" in calls[1].headers, false);
  });

  test(`${label} 401 retry: a refreshed valid token is sent on the retry`, async () => {
    const mod = await fresh();
    globalThis.__getToken = async (_ac, force) => ({ token: force ? "fresh" : "stale" });
    const calls = fakeFetch([401, 200]);
    await mod.appCheckedFetch("/api/chat-send", { method: "POST" }, opts);
    assert.deepEqual(calls.map((c) => c.headers["X-Firebase-AppCheck"]), ["stale", "fresh"]);
  });
}

test("publicFetch never asks for a token", async () => {
  const mod = await fresh();
  let tokenCalls = 0;
  globalThis.__getToken = async () => {
    tokenCalls += 1;
    return { token: "x" };
  };
  const calls = fakeFetch();
  await mod.publicFetch("/api/chat-locations");
  assert.equal(tokenCalls, 0);
  assert.equal(calls[0].method, "GET");
  assert.equal(calls[0].headers["X-Firebase-AppCheck"], undefined);
});

// ---------------------------------------------------------------------------
// Wiring
// ---------------------------------------------------------------------------

test("wiring: only chat.ts's general widget passes the bounded wait; order chat, shop and reserve do not", () => {
  const src = fs.readFileSync(CHAT_TS, "utf8");
  const split = src.indexOf("function initOrderChat()");
  assert.ok(split > 0);
  const general = src.slice(0, split);
  const order = src.slice(split);
  const calls = (t) => (t.match(/appCheckedFetch\(/g) || []).length;
  assert.equal(calls(general), 3, "send, poll, contact");
  assert.equal((general.match(/\}, CHAT_TOKEN_WAIT\)/g) || []).length, 3, "each general call passes CHAT_TOKEN_WAIT");
  for (const url of ["/api/chat-send", "/api/chat-poll", "/api/chat-contact"]) {
    assert.match(general, new RegExp(`appCheckedFetch\\("${url}"`), url);
  }
  assert.ok(calls(order) >= 3, "order chat still uses appCheckedFetch");
  assert.doesNotMatch(order, /CHAT_TOKEN_WAIT|boundedWaitMs/, "order chat keeps the unbounded wait");
  assert.match(general, /publicFetch\("\/api\/chat-locations"\)/);
  assert.doesNotMatch(src, /await fetch\(|\bfetch\("\/api/, "no bare fetch()");

  const scripts = path.resolve(here, "../src/scripts");
  const others = fs.readdirSync(scripts).filter((f) => f.endsWith(".ts") && f !== "chat.ts");
  assert.ok(others.some((f) => f.startsWith("shop-")) && others.includes("reserve.ts"));
  for (const f of others) {
    assert.doesNotMatch(fs.readFileSync(path.join(scripts, f), "utf8"), /boundedWaitMs|CHAT_TOKEN_WAIT/, f);
  }
});
