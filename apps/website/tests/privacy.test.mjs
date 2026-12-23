/**
 * The privacy page must tell visitors about the AI chat assistant.
 * Reads the .astro source as text. Run: node --test "tests/*.test.*"
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("../src/pages/privacy.astro", import.meta.url), "utf8");

test("privacy page has a Chat assistant section naming Anthropic and the 90-day log", () => {
  assert.match(src, /title: "Chat assistant"/);
  assert.match(src, /Anthropic/);
  assert.match(src, /90 days/);
});

test("Who sees it mentions the tools used to run the chat", () => {
  assert.match(src, /Only our SharEat team and the tools we use to run our chat./);
});

test("privacy page last-updated date is October 2026", () => {
  assert.match(src, /label: "Last updated", value: "October 2026"/);
});
