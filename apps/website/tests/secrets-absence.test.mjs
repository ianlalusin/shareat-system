import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const WEBSITE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SKIPPED_DIRS = new Set(["node_modules", "dist", ".astro", ".git"]);
const BINARY_EXTS = new Set([
  ".webp", ".png", ".jpg", ".jpeg", ".gif", ".ico", ".avif",
  ".woff", ".woff2", ".ttf", ".otf", ".eot",
  ".mp3", ".mp4", ".wav", ".ogg", ".pdf", ".zip",
]);

const SECRET_PREFIXES = [["sk", "-"].join(""), ["AI", "za"].join("")];
const SECRET_PATTERN = new RegExp(`(?<![A-Za-z0-9_-])(?:${SECRET_PREFIXES.join("|")})`);

function scanTree(rootDir) {
  const violations = [];
  function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (SKIPPED_DIRS.has(entry.name)) continue;
        walk(path.join(dir, entry.name));
        continue;
      }
      const full = path.join(dir, entry.name);
      const rel = path.relative(rootDir, full).replace(/\\/g, "/");
      if (/^\.env/i.test(entry.name) && entry.name !== ".env.example") {
        violations.push(`forbidden env file: ${rel}`);
      }
      if (/\.pem$/i.test(entry.name)) {
        violations.push(`forbidden pem file: ${rel}`);
      }
      const ext = path.extname(entry.name).toLowerCase();
      if (BINARY_EXTS.has(ext)) continue;
      const content = readFileSync(full, "utf8");
      const m = SECRET_PATTERN.exec(content);
      if (m) {
        violations.push(`secret-like prefix "${m[0]}" in ${rel}`);
      }
    }
  }
  walk(rootDir);
  return violations;
}

test("apps/website contains no forbidden env files, pem files, or API key prefixes", () => {
  const violations = scanTree(WEBSITE_ROOT);
  assert.deepEqual(violations, []);
});

test("mutant controls: scanner flags env, pem, and API key prefixes while allowing .env.example", () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "shareat-website-secrets-"));
  try {
    writeFileSync(path.join(tmp, ".env.example"), "PUBLIC_SHOP_ENABLED=\n");
    assert.deepEqual(scanTree(tmp), []);

    writeFileSync(path.join(tmp, ".env"), "PUBLIC_SHOP_ENABLED=true\n");
    writeFileSync(path.join(tmp, "key.pem"), "dummy");
    writeFileSync(path.join(tmp, "a.txt"), ["sk", "-test123456"].join(""));
    writeFileSync(path.join(tmp, "b.txt"), ["AI", "zaSyDummyKey"].join(""));

    const found = scanTree(tmp);
    assert.equal(found.length, 4, `expected 4 violations, got: ${found.join("; ")}`);
    assert.ok(found.some((v) => v.includes(".env")));
    assert.ok(found.some((v) => v.includes("key.pem")));
    assert.ok(found.some((v) => v.includes("a.txt")));
    assert.ok(found.some((v) => v.includes("b.txt")));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
