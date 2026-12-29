import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const WEBSITE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REQUIRED_ROUTES = [
  "/",
  "/shop",
  "/shop/checkout",
  "/shop/order",
  "/menu",
  "/reserve",
  "/branches",
];

function routeHtmlPath(distDir, route) {
  if (route === "/") {
    const p = path.join(distDir, "index.html");
    return existsSync(p) ? p : null;
  }
  const clean = route.replace(/^\/+/, "");
  const asDir = path.join(distDir, clean, "index.html");
  if (existsSync(asDir)) return asDir;
  const asFile = path.join(distDir, `${clean}.html`);
  if (existsSync(asFile)) return asFile;
  return null;
}

function findMissingRoutes(distDir) {
  const missing = [];
  for (const route of REQUIRED_ROUTES) {
    const file = routeHtmlPath(distDir, route);
    if (!file) {
      missing.push(route);
      continue;
    }
    const html = readFileSync(file, "utf8");
    if (!/<html[\s>]/i.test(html)) {
      missing.push(`${route} (not HTML)`);
    }
  }
  return missing;
}

test("astro build outputs the home page and all required public routes", () => {
  const outDir = mkdtempSync(path.join(os.tmpdir(), "shareat-website-dist-"));
  try {
    const candidates = [
      path.join(WEBSITE_ROOT, "node_modules", "astro", "bin", "astro.mjs"),
      path.resolve(WEBSITE_ROOT, "..", "..", "node_modules", "astro", "bin", "astro.mjs"),
      path.join(WEBSITE_ROOT, "node_modules", "astro", "astro.js"),
      path.resolve(WEBSITE_ROOT, "..", "..", "node_modules", "astro", "astro.js"),
    ];
    const cli = candidates.find((p) => existsSync(p));
    assert.ok(cli, `astro CLI not found in: ${candidates.join(", ")}`);

    execFileSync(process.execPath, [cli, "build", "--outDir", outDir], {
      cwd: WEBSITE_ROOT,
      stdio: "pipe",
    });

    const missing = findMissingRoutes(outDir);
    assert.deepEqual(missing, [], `missing built routes: ${missing.join(", ")}`);
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

test("mutant control: missing route fails route verification", () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "shareat-website-empty-"));
  try {
    writeFileSync(path.join(tmp, "index.html"), "<!doctype html><html><body>ok</body></html>");
    const missing = findMissingRoutes(tmp);
    assert.ok(missing.includes("/shop"));
    assert.ok(missing.includes("/branches"));
    assert.ok(!missing.includes("/"));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
