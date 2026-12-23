/**
 * src/lib/hours.ts — the parser behind schema.org openingHoursSpecification and the
 * "open now" badge (WP-S2b / WP-D4). Filipino "NN" (noon) and "MN" (midnight) included.
 * Bundled with Astro's esbuild like the other client tests; no new dependency.
 *
 * Run: node --test tests/
 */

import test from "node:test";
import assert from "node:assert/strict";
import * as esbuild from "esbuild";
import { fileURLToPath } from "node:url";
import path from "node:path";

const HOURS_TS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src/lib/hours.ts");
const built = await esbuild.build({ entryPoints: [HOURS_TS], bundle: true, write: false, format: "esm", platform: "neutral" });
const hours = await import("data:text/javascript;base64," + Buffer.from(built.outputFiles[0].text, "utf8").toString("base64"));

test("parseHours handles every format the branch files use", () => {
  assert.deepEqual(hours.parseHours("9:00 AM – 12:00 MN"), { opens: "09:00", closes: "23:59" });
  assert.deepEqual(hours.parseHours("12:00 NN – 10:00 PM"), { opens: "12:00", closes: "22:00" });
  assert.deepEqual(hours.parseHours("11:00 AM – 11:00 PM"), { opens: "11:00", closes: "23:00" });
  assert.deepEqual(hours.parseHours("9:00 AM – 9:00 PM"), { opens: "09:00", closes: "21:00" });
  assert.deepEqual(hours.parseHours("7:30 AM – 11:00 PM (Grab / Foodpanda)"), { opens: "07:30", closes: "23:00" });
  assert.equal(hours.parseHours("by appointment"), null);
  assert.equal(hours.parseHours(undefined), null);
});

test("openingHoursSpecification covers seven days by default", () => {
  const spec = hours.openingHoursSpecification({ opens: "09:00", closes: "23:59" });
  assert.equal(spec["@type"], "OpeningHoursSpecification");
  assert.equal(spec.dayOfWeek.length, 7);
  assert.equal(spec.dayOfWeek[0], "https://schema.org/Monday");
  assert.equal(spec.opens, "09:00");
});

test("isOpenNow evaluates in Asia/Manila", () => {
  const range = { opens: "09:00", closes: "22:00" };
  // 2026-09-25 14:00 Manila = 06:00 UTC
  assert.equal(hours.isOpenNow(range, new Date("2026-09-25T06:00:00Z")), true);
  // 2026-09-25 23:30 Manila = 15:30 UTC
  assert.equal(hours.isOpenNow(range, new Date("2026-09-25T15:30:00Z")), false);
  // 08:59 Manila = 00:59 UTC → not yet open
  assert.equal(hours.isOpenNow(range, new Date("2026-09-25T00:59:00Z")), false);
});

test("toE164 normalises PH numbers", () => {
  assert.equal(hours.toE164("0968 231 1015"), "+639682311015");
  assert.equal(hours.toE164("+639954560926"), "+639954560926");
  assert.equal(hours.toE164("0"), undefined);
  assert.equal(hours.toE164(null), undefined);
});
