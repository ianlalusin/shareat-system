import test from "node:test";
import assert from "node:assert/strict";
import { resolvePhone } from "../src/lib/branch-phone.mjs";

test("prefers the live POS number when set", () => {
  assert.equal(resolvePhone("0968 231 1015", "0900 000 0000"), "0968 231 1015");
});

test("falls back to the branch's hand-typed number when POS has none", () => {
  assert.equal(resolvePhone(null, "0968 231 1015"), "0968 231 1015");
  assert.equal(resolvePhone(undefined, "0968 231 1015"), "0968 231 1015");
});

test("treats a whitespace-only POS number as unset and falls back", () => {
  assert.equal(resolvePhone("   ", "0968 231 1015"), "0968 231 1015");
});

test("returns null when neither source has a number", () => {
  assert.equal(resolvePhone(null, null), null);
  assert.equal(resolvePhone(undefined, undefined), null);
  assert.equal(resolvePhone("", "  "), null);
});

test("trims surrounding whitespace on the winning value", () => {
  assert.equal(resolvePhone("  0968 231 1015  ", null), "0968 231 1015");
});

test("rejects a POS value too short to be a real number (e.g. a stray '0') and falls back", () => {
  assert.equal(resolvePhone("0", "0968 231 1015"), "0968 231 1015");
  assert.equal(resolvePhone("0", null), null);
});
