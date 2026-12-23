import test from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./helpers/load-ts.mjs";

const seo = await loadTs("src/lib/seo.ts");
const { BRANCHES } = await loadTs("src/data/branches.ts");
const lipa = BRANCHES.find((b) => b.slug === "lipa");
const davao = BRANCHES.find((b) => b.slug === "davao");

test("menuJsonLd shapes a branch's per-head prices into schema.org Menu/MenuSection/MenuItem/Offer", () => {
  const result = seo.menuJsonLd(lipa);
  assert.equal(result["@context"], "https://schema.org");
  assert.equal(result["@type"], "Menu");
  assert.equal(result.name, "SharEat Lipa unli menu");
  const section = result.hasMenuSection[0];
  assert.equal(section["@type"], "MenuSection");
  const seafood = section.hasMenuItem.find((i) => i.name === "Seafood Cruise");
  assert.equal(seafood["@type"], "MenuItem");
  assert.deepEqual(
    seafood.offers.map((o) => [o.name, o.price, o.priceCurrency]),
    [["Per head", 398, "PHP"]],
  );
});

test("a set with one price for lunch and dinner gets a single per-head offer", () => {
  const item = seo.menuJsonLd(lipa).hasMenuSection[0].hasMenuItem.find((i) => i.name === "Starter Grill Duo");
  assert.equal(item.offers.length, 1);
  assert.equal(item.offers[0].price, 298);
});

test("a lunch-only set (Davao Pork Premium) has no dinner offer", () => {
  const item = seo.menuJsonLd(davao).hasMenuSection[0].hasMenuItem.find((i) => i.name === "Pork Premium");
  assert.deepEqual(item.offers.map((o) => o.name), ["Lunch"]);
});

test("canonical and schema URLs are slash-less to match Firebase's trailingSlash:false", () => {
  assert.equal(seo.absoluteUrl("/menu/"), "https://shareat.net/menu");
  assert.equal(seo.absoluteUrl("/"), "https://shareat.net/");
  assert.equal(seo.absoluteUrl("/branches/lipa/#x"), "https://shareat.net/branches/lipa#x");
});
