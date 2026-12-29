// T-778 WO-9c tests: isWired + unwired contact fallback + v1/v2 gating.
import test from "node:test";
import assert from "node:assert/strict";
import * as esbuild from "esbuild";
import { fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));

async function bundleSiteApi(base) {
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
                ? "export const initializeAppCheck = () => ({}); export class ReCaptchaV3Provider { constructor() {} } export const getToken = async () => ({ token: 'tok' });"
                : "export const initializeApp = () => ({}); export const getApps = () => [];",
            loader: "js",
          }));
        },
      },
    ],
  });
  return built.outputFiles[0].text;
}

const branchesBuilt = await esbuild.build({
  entryPoints: [path.resolve(here, "../src/lib/site-branches.ts")],
  bundle: true,
  write: false,
  format: "esm",
  platform: "neutral",
  logLevel: "silent",
});
const siteBranches = await import(
  "data:text/javascript;base64," + Buffer.from(branchesBuilt.outputFiles[0].text, "utf8").toString("base64")
);

const BASE = "https://order.example.test";
const SRC_SET = await bundleSiteApi(BASE);
let seq = 0;
const loadApi = () =>
  import("data:text/javascript;base64," + Buffer.from(`${SRC_SET}\n// wo9c ${++seq}`, "utf8").toString("base64"));

const json = (body, status = 200) => ({ status, ok: status < 400, json: async () => body });

test("isWired is true only for v1; false for v2 and false when v2 list is down (unavailable)", async () => {
  const api = await loadApi();
  globalThis.fetch = async () => json({ ok: true, stores: [{ code: "LIPA" }] });

  assert.equal(await api.isWired({ storeCode: "LIPA" }, "reserve"), false);
  assert.equal(await api.isWired({ storeCode: "LIPA" }, "chat"), false);
  assert.equal(await api.isWired({ storeCode: "MALVAR" }, "reserve"), true);
  assert.equal(await api.isWired({ storeCode: null }, "chat"), true);

  const downApi = await loadApi();
  globalThis.fetch = async () => json({ ok: false }, 500);
  assert.equal(await downApi.isWired({ storeCode: "LIPA" }, "reserve"), false);
  assert.equal(await downApi.isWired({ storeCode: "LIPA" }, "chat"), false);
  assert.equal(await downApi.isWired({ storeCode: "" }, "reserve"), true);
});

test("isWired makes no v2 call when branch has no storeCode", async () => {
  const api = await loadApi();
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(url);
    return json({ ok: true, stores: [] });
  };
  assert.equal(await api.isWired({ storeCode: null }, "reserve"), true);
  assert.equal(await api.isWired({ storeCode: "" }, "chat"), true);
  assert.equal(calls.length, 0);
});

test("unwiredContactFor returns tel: link when phone is set, else Facebook link", () => {
  assert.deepEqual(
    siteBranches.unwiredContactFor({ phone: "0968 231 1015", facebook: "https://m.me/shareatlipa" }),
    { kind: "phone", label: "0968 231 1015", href: "tel:09682311015" },
  );
  assert.deepEqual(
    siteBranches.unwiredContactFor({ phone: null, facebook: "https://m.me/shareatdavao" }),
    { kind: "facebook", label: "Message on Facebook", href: "https://m.me/shareatdavao" },
  );
  assert.deepEqual(
    siteBranches.unwiredContactFor({ phone: "", facebook: null }, "https://www.facebook.com/shareatdavao"),
    { kind: "facebook", label: "Message on Facebook", href: "https://www.facebook.com/shareatdavao" },
  );
  assert.equal(siteBranches.unwiredContactFor({ phone: null, facebook: null }), null);
});

test("branchesForScript derives slug from Astro 7 glob entry id when slug is absent", () => {
  const out = siteBranches.branchesForScript([
    {
      id: "lipa.md",
      data: { name: "Shareat Lipa", address: "Lipa City", storeCode: "LIPA", storeId: "v1-lipa", phone: "0917 000 0000" },
    },
  ]);
  assert.equal(out[0].slug, "lipa");
  assert.equal(siteBranches.findBranchBySlug(out, "lipa")?.storeCode, "LIPA");
});

test("isWired makes zero v2 fetches when PUBLIC_SITE_API_BASE is unset", async () => {
  const unsetSrc = await bundleSiteApi(undefined);
  const api = await import("data:text/javascript;base64," + Buffer.from(`${unsetSrc}\n// unset`, "utf8").toString("base64"));
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(url);
    return json({ ok: true, stores: [{ code: "LIPA" }] });
  };
  assert.equal(await api.isWired({ storeCode: "LIPA" }, "reserve"), true);
  assert.equal(calls.length, 0);
});
