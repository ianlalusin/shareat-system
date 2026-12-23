#!/usr/bin/env node
// Page-weight / SEO smoke audit. Builds nothing — point it at a running server.
//   node scripts/audit-pages.mjs                          (default http://localhost:9007)
//   node scripts/audit-pages.mjs --base https://shareat.net
// Each route is loaded in headless Chromium and scrolled top to bottom so
// lazy-loaded images are counted too. Transfer size = sum of content-length
// headers (falls back to the body length when a response has none).
// Every route is measured twice: at deviceScaleFactor 1 and 2 (390x844 both
// times). Exits 1 if any page > PAGE_BUDGET_KB (HOME_BUDGET_KB for "/") at DPR 1,
// any page > PAGE_BUDGET_DPR2_KB at DPR 2, or any single image > IMAGE_BUDGET_KB.
// Pass --dpr N to add one extra, report-only pass at that density (e.g. 3).
// 1 KB = 1,024 bytes throughout. (WP-S2a)
import { chromium } from "playwright";

const PAGE_BUDGET_KB = 1024;
const IMAGE_BUDGET_KB = 300;
const HOME_BUDGET_KB = 700;
const PAGE_BUDGET_DPR2_KB = 1536;
const pageBudget = (route, dpr) => (dpr >= 2 ? PAGE_BUDGET_DPR2_KB : route === "/" ? HOME_BUDGET_KB : PAGE_BUDGET_KB);
const ROUTES = [
  "/",
  "/menu",
  "/menu/lipa",
  "/locations",
  "/locations/lipa/",
  "/about",
  "/promos",
  "/events",
  "/services",
  "/grill-at-home",
  "/reserve",
  "/shop",
];

const argv = process.argv.slice(2);
const baseIdx = argv.indexOf("--base");
const dprIdx = argv.indexOf("--dpr");
const EXTRA_DPR = dprIdx >= 0 && argv[dprIdx + 1] ? Number(argv[dprIdx + 1]) : null;
// Gated passes first; an optional extra density is reported but never fails the run.
const PASSES = [
  { dpr: 1, gated: true },
  { dpr: 2, gated: true },
  ...(EXTRA_DPR && EXTRA_DPR !== 1 && EXTRA_DPR !== 2 ? [{ dpr: EXTRA_DPR, gated: false }] : []),
];
const BASE = (baseIdx >= 0 && argv[baseIdx + 1] ? argv[baseIdx + 1] : "http://localhost:9007").replace(/\/$/, "");

const kb = (bytes) => bytes / 1024;
const fmt = (bytes) => `${kb(bytes).toFixed(1)}KB`;

// content-length when the server sends one; otherwise (chunked / compressed
// streams) the encoded body bytes Chromium actually received — never the
// decoded size, which would overstate gzip/brotli/zstd responses. A repeat
// request answered from the browser cache (e.g. reCAPTCHA's script loaded by
// both the page and its iframe) transfers nothing and counts 0.
async function sizeOf(response) {
  let wire;
  try {
    wire = (await response.request().sizes()).responseBodySize;
  } catch {
    return 0; // redirects / aborted bodies carry nothing
  }
  if (wire <= 0) return 0;
  const header = response.headers()["content-length"];
  if (header && !Number.isNaN(Number(header))) return Number(header);
  return wire;
}

async function auditRoute(browser, route, dpr) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: dpr });
  const page = await context.newPage();
  const pending = [];
  page.on("response", (response) => {
    pending.push(
      (async () => ({
        url: response.url(),
        type: response.request().resourceType(),
        bytes: await sizeOf(response),
      }))()
    );
  });

  const response = await page.goto(BASE + route, { waitUntil: "networkidle", timeout: 60000 });
  const status = response ? response.status() : 0;

  // Scroll through the page so loading="lazy" images are fetched and counted.
  await page.evaluate(async () => {
    const step = Math.max(200, Math.floor(window.innerHeight * 0.8));
    for (let y = 0; y < document.documentElement.scrollHeight; y += step) {
      window.scrollTo(0, y);
      await new Promise((r) => setTimeout(r, 60));
    }
    window.scrollTo(0, document.documentElement.scrollHeight);
  });
  await page.waitForLoadState("networkidle").catch(() => {});

  const facts = await page.evaluate(() => {
    const types = [];
    document.querySelectorAll('script[type="application/ld+json"]').forEach((s) => {
      try {
        const data = JSON.parse(s.textContent || "null");
        (Array.isArray(data) ? data : [data]).forEach((d) => d && d["@type"] && types.push(d["@type"]));
      } catch {
        types.push("INVALID");
      }
    });
    const missingAlt = [...document.querySelectorAll("img")]
      .filter((img) => !img.hasAttribute("alt"))
      .map((img) => img.getAttribute("src") || "(no src)");
    return {
      title: document.title,
      h1: document.querySelectorAll("h1").length,
      ldTypes: types,
      missingAlt,
    };
  });

  const rows = await Promise.all(pending);
  await context.close();

  const total = rows.reduce((sum, r) => sum + r.bytes, 0);
  const js = rows.filter((r) => r.type === "script").reduce((sum, r) => sum + r.bytes, 0);
  const images = rows.filter((r) => r.type === "image");
  const largest = images.reduce((a, b) => (b.bytes > (a?.bytes ?? -1) ? b : a), null);
  const overImages = images.filter((r) => kb(r.bytes) > IMAGE_BUDGET_KB);
  return { route, status, total, js, images, largest, overImages, ...facts };
}

const browser = await chromium.launch();
let failed = false;
console.log(
  `Auditing ${BASE} at 390px (budgets: DPR1 page ${PAGE_BUDGET_KB}KB, / ${HOME_BUDGET_KB}KB; DPR2 page ${PAGE_BUDGET_DPR2_KB}KB; image ${IMAGE_BUDGET_KB}KB; 1KB=1024B)`
);
for (const pass of PASSES) {
  console.log(`\n== DPR ${pass.dpr}${pass.gated ? "" : " (report only)"} ==`);
  for (const route of ROUTES) {
    try {
      const r = await auditRoute(browser, route, pass.dpr);
      const largestName = r.largest ? decodeURIComponent(new URL(r.largest.url).pathname.split("/").pop()) : "-";
      const pageOver = kb(r.total) > pageBudget(route, pass.dpr);
      const bad = pageOver || r.overImages.length > 0 || r.status >= 400;
      if (bad && pass.gated) failed = true;
      console.log(
        [
          bad ? (pass.gated ? "FAIL" : "over") : "ok  ",
          route.padEnd(17),
          `status=${r.status}`,
          `total=${fmt(r.total)}`,
          `js=${fmt(r.js)}`,
          `imgs=${r.images.length}`,
          `largest=${largestName} ${r.largest ? fmt(r.largest.bytes) : ""}`.trim(),
          `h1=${r.h1}`,
          `ld=[${r.ldTypes.join(",")}]`,
          `noAlt=${r.missingAlt.length ? r.missingAlt.join(",") : 0}`,
          `title="${r.title}"`,
        ].join(" | ")
      );
      for (const img of r.overImages) console.log(`      image over budget: ${img.url} ${fmt(img.bytes)}`);
    } catch (err) {
      if (pass.gated) failed = true;
      console.log(`FAIL ${route} | ${err.message}`);
    }
  }
}
await browser.close();
process.exit(failed ? 1 : 0);
