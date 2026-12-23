/**
 * WP-H1 — order-bound chat. Client-side proof that the order thread and the
 * site-wide widget thread do not share a localStorage slot.
 *
 * chat.ts is bundled with the esbuild that already ships inside Astro/Vite (no
 * new dependency) and imported as a data: URL, with the browser globals stubbed
 * so its boot() finds no DOM and bails — exactly what happens on a page that
 * mounts neither chat.
 *
 * Run: node --test "tests/**\/*.test.*"
 */

import test from "node:test";
import assert from "node:assert/strict";
import * as esbuild from "esbuild";
import { fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const CHAT_TS = path.resolve(here, "../src/scripts/chat.ts");

function memStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    get size() {
      return map.size;
    },
    keys: () => [...map.keys()],
  };
}

// The site-wide widget's key, hardcoded here on purpose: if chat.ts ever changes
// it, this test must fail rather than follow along.
const GENERAL_KEY = "shareat:chat";

const store = memStorage();
globalThis.localStorage = store;
globalThis.document = {
  readyState: "complete",
  getElementById: () => null,
  addEventListener: () => {},
};
globalThis.location = { search: "" };
globalThis.window = { setInterval: () => 0, clearInterval: () => {} };

const built = await esbuild.build({
  entryPoints: [CHAT_TS],
  bundle: true,
  write: false,
  format: "esm",
  platform: "neutral",
  plugins: [
    {
      name: "stub-firebase-client",
      setup(build) {
        build.onResolve({ filter: /firebase-client$/ }, () => ({ path: "fb", namespace: "stub" }));
        build.onLoad({ filter: /.*/, namespace: "stub" }, () => ({
          contents:
            "export const appCheckedFetch = async () => ({ ok: false, json: async () => ({}) });" +
            "export const getAppCheckInstance = () => {};" +
            "export const publicFetch = async () => ({ ok: false, json: async () => ({}) });",
          loader: "js",
        }));
      },
    },
  ],
});

const chat = await import(
  "data:text/javascript;base64," + Buffer.from(built.outputFiles[0].text, "utf8").toString("base64")
);

test("the general widget keeps its original, un-namespaced key", () => {
  assert.equal(chat.chatStorageKey(), GENERAL_KEY);
  assert.equal(chat.chatStorageKey(null), GENERAL_KEY);
  assert.equal(chat.chatStorageKey(undefined), GENERAL_KEY);
  assert.equal(chat.chatStorageKey(""), GENERAL_KEY);
});

test("an order thread gets its own namespaced key", () => {
  assert.equal(chat.chatStorageKey("ord_abc123"), "shareat:chat:order:ord_abc123");
  assert.notEqual(chat.chatStorageKey("ord_abc123"), GENERAL_KEY);
});

test("an order thread and a widget thread coexist without overwriting each other", () => {
  const widget = { storeId: "S1", threadId: "widget-thread", customerName: "Ana", phone: null };
  const order = {
    storeId: "S1",
    threadId: "order_ord_abc123",
    orderId: "ord_abc123",
    token: "a".repeat(32),
    customerName: "Ian L.",
    phone: "+639171234567",
  };

  chat.writeChatState(chat.chatStorageKey(), widget);
  const widgetRaw = localStorage.getItem(GENERAL_KEY);

  chat.writeChatState(chat.chatStorageKey(order.orderId), order);

  // The widget slot is byte-for-byte what it was before the order write.
  assert.equal(localStorage.getItem(GENERAL_KEY), widgetRaw);

  const readWidget = chat.readChatState(chat.chatStorageKey());
  const readOrder = chat.readChatState(chat.chatStorageKey(order.orderId));

  assert.equal(readWidget.threadId, "widget-thread");
  assert.equal(readWidget.orderId, undefined);
  assert.equal(readOrder.threadId, "order_ord_abc123");
  assert.equal(readOrder.orderId, "ord_abc123");
  assert.equal(readOrder.token, "a".repeat(32));

  assert.deepEqual(localStorage.keys().sort(), [GENERAL_KEY, "shareat:chat:order:ord_abc123"]);
});

test("two different orders keep separate slots", () => {
  chat.writeChatState(chat.chatStorageKey("o1"), { storeId: "S1", threadId: "order_o1", orderId: "o1", token: "t1", customerName: "", phone: null });
  chat.writeChatState(chat.chatStorageKey("o2"), { storeId: "S1", threadId: "order_o2", orderId: "o2", token: "t2", customerName: "", phone: null });

  assert.equal(chat.readChatState(chat.chatStorageKey("o1")).threadId, "order_o1");
  assert.equal(chat.readChatState(chat.chatStorageKey("o2")).threadId, "order_o2");
});

test("clearing an order slot leaves the widget slot alone", () => {
  chat.writeChatState(chat.chatStorageKey(), { storeId: "S1", threadId: "widget-thread", customerName: "Ana", phone: null });
  chat.writeChatState(chat.chatStorageKey("o9"), { storeId: "S1", threadId: "order_o9", orderId: "o9", token: "t", customerName: "", phone: null });

  chat.writeChatState(chat.chatStorageKey("o9"), null);

  assert.equal(chat.readChatState(chat.chatStorageKey("o9")), null);
  assert.equal(chat.readChatState(chat.chatStorageKey()).threadId, "widget-thread");
});

test("malformed or partial saved state reads back as null", () => {
  localStorage.setItem("shareat:chat:order:bad", "{not json");
  assert.equal(chat.readChatState("shareat:chat:order:bad"), null);

  localStorage.setItem("shareat:chat:order:partial", JSON.stringify({ storeId: "S1" }));
  assert.equal(chat.readChatState("shareat:chat:order:partial"), null);
});
