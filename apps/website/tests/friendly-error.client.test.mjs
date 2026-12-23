import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import esbuild from "esbuild";

const src = fs.readFileSync(new URL("../src/lib/friendly-error.ts", import.meta.url), "utf8");
const js = (await esbuild.transform(src, { loader: "ts", format: "esm" })).code;
const { friendlyError } = await import("data:text/javascript;base64," + Buffer.from(js).toString("base64"));
const FALLBACK = "Please try again in a minute.";

test("a network failure (TypeError) reads as a connection problem", () => {
  assert.match(friendlyError(new TypeError("Failed to fetch"), FALLBACK), /Check your connection/);
});

test("parser and browser noise never reaches the customer", () => {
  for (const m of [`Unexpected token '<', "<!DOCTYPE "... is not valid JSON`, "NetworkError when attempting to fetch resource.", "undefined", "x".repeat(400)]) {
    assert.equal(friendlyError(new Error(m), FALLBACK), FALLBACK, m.slice(0, 30));
  }
});

test("a plain server message passes through unchanged", () => {
  assert.equal(friendlyError(new Error("Reservation time is in the past"), FALLBACK), "Reservation time is in the past");
});

test("nothing usable falls back", () => {
  assert.equal(friendlyError(null, FALLBACK), FALLBACK);
  assert.equal(friendlyError(new Error(""), FALLBACK), FALLBACK);
});
