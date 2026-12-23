import test from "node:test";
import assert from "node:assert/strict";
import { mergeBranchMenu, formatPeso } from "../src/lib/menu-merge.mjs";

function pkg(overrides = {}) {
  return {
    id: "p1",
    packageName: "LT-Seafood Cruise",
    pricePerHead: 378,
    isBundle: false,
    bundlePrice: null,
    bundleMaxCap: null,
    bundleExtraHeadPrice: null,
    isEnabled: true,
    sortOrder: 0,
    menuScheduleId: "lunch",
    ...overrides,
  };
}

const LUNCH = { id: "lunch", name: "Lunch", startTime: "08:00", isActive: true, isArchived: false };
const DINNER = { id: "dinner", name: "Dinner", startTime: "17:00", isActive: true, isArchived: false };

test("disabled packages are excluded", () => {
  const { sections } = mergeBranchMenu([pkg({ isEnabled: false })], [LUNCH], []);
  assert.equal(sections.length, 0);
});

test("a package's section comes from its resolved schedule name, not its name prefix", () => {
  const { sections } = mergeBranchMenu(
    [pkg({ packageName: "LT-Seafood Cruise", menuScheduleId: "lunch" })],
    [LUNCH],
    []
  );
  assert.equal(sections.length, 1);
  assert.equal(sections[0].title, "Lunch");
});

test("the LT-/DT- prefix is stripped from the display base name (hyphen and underscore both)", () => {
  const { sections } = mergeBranchMenu(
    [
      pkg({ id: "a", packageName: "LT-Seafood Cruise", menuScheduleId: "lunch" }),
      pkg({ id: "b", packageName: "DT_Pork and Beef", menuScheduleId: "dinner" }),
    ],
    [LUNCH, DINNER],
    []
  );
  const allPackages = sections.flatMap((s) => s.packages);
  assert.deepEqual(
    allPackages.map((p) => p.baseName).sort(),
    ["Pork and Beef", "Seafood Cruise"]
  );
});

test("a package with no menuScheduleId falls into an All Day section", () => {
  const { sections } = mergeBranchMenu(
    [pkg({ packageName: "Barkada Bundle", menuScheduleId: null })],
    [LUNCH, DINNER],
    []
  );
  assert.equal(sections.length, 1);
  assert.equal(sections[0].title, "All Day");
  assert.equal(sections[0].packages[0].baseName, "Barkada Bundle");
});

test("a menuScheduleId pointing at an inactive schedule also falls into All Day", () => {
  const inactiveLunch = { ...LUNCH, isActive: false };
  const { sections } = mergeBranchMenu(
    [pkg({ packageName: "LT-Seafood Cruise", menuScheduleId: "lunch" })],
    [inactiveLunch],
    []
  );
  assert.equal(sections[0].title, "All Day");
});

test("sections sort by the schedule's startTime; All Day always sorts last", () => {
  const { sections } = mergeBranchMenu(
    [
      pkg({ id: "a", packageName: "Barkada Bundle", menuScheduleId: null }),
      pkg({ id: "b", packageName: "DT-Triple Feast", menuScheduleId: "dinner" }),
      pkg({ id: "c", packageName: "LT-Triple Feast", menuScheduleId: "lunch" }),
    ],
    [LUNCH, DINNER],
    []
  );
  assert.deepEqual(sections.map((s) => s.title), ["Lunch", "Dinner", "All Day"]);
});

test("malformed schedule times sort deterministically after valid schedules and before All Day", () => {
  const malformed = { id: "bad", name: "Odd Hours", startTime: "not-a-time", isActive: true, isArchived: false };
  const { sections } = mergeBranchMenu(
    [
      pkg({ id: "a", packageName: "Barkada Bundle", menuScheduleId: null }),
      pkg({ id: "b", packageName: "Odd Hours Set", menuScheduleId: "bad" }),
      pkg({ id: "c", packageName: "DT-Triple Feast", menuScheduleId: "dinner" }),
      pkg({ id: "d", packageName: "LT-Triple Feast", menuScheduleId: "lunch" }),
    ],
    [malformed, DINNER, LUNCH],
    []
  );
  assert.deepEqual(sections.map((s) => s.title), ["Lunch", "Dinner", "Odd Hours", "All Day"]);
});

test("packages within a section sort by sortOrder", () => {
  const { sections } = mergeBranchMenu(
    [
      pkg({ id: "a", packageName: "LT-Triple Feast", sortOrder: 2, menuScheduleId: "lunch" }),
      pkg({ id: "b", packageName: "LT-Seafood Cruise", sortOrder: 1, menuScheduleId: "lunch" }),
    ],
    [LUNCH],
    []
  );
  assert.deepEqual(
    sections[0].packages.map((p) => p.baseName),
    ["Seafood Cruise", "Triple Feast"]
  );
});

test("a matching packageCopy entry supplies description and meats, no warning", () => {
  const { sections, warnings } = mergeBranchMenu(
    [pkg({ packageName: "LT-Seafood Cruise", menuScheduleId: "lunch" })],
    [LUNCH],
    [{ baseName: "Seafood Cruise", description: "Pork, Beef, Chicken & Seafood", meats: ["Pork", "Beef", "Chicken", "Seafood"] }]
  );
  assert.equal(sections[0].packages[0].description, "Pork, Beef, Chicken & Seafood");
  assert.deepEqual(sections[0].packages[0].meats, ["Pork", "Beef", "Chicken", "Seafood"]);
  assert.equal(warnings.length, 0);
});

test("a missing packageCopy entry still renders (name + price), with a warning naming the package", () => {
  const { sections, warnings } = mergeBranchMenu(
    [pkg({ packageName: "LT-New Package", menuScheduleId: "lunch" })],
    [LUNCH],
    []
  );
  assert.equal(sections[0].packages[0].description, null);
  assert.deepEqual(sections[0].packages[0].meats, []);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /New Package/);
});

test("a per-head package prices by pricePerHead", () => {
  const { sections } = mergeBranchMenu([pkg({ pricePerHead: 378, menuScheduleId: "lunch" })], [LUNCH], []);
  assert.deepEqual(sections[0].packages[0].price, { type: "perHead", amount: 378 });
});

test("a bundle package prices by bundlePrice/bundleMaxCap, not pricePerHead", () => {
  const { sections } = mergeBranchMenu(
    [
      pkg({
        packageName: "Squad Bundle",
        isBundle: true,
        bundlePrice: 1499,
        bundleMaxCap: 4,
        bundleExtraHeadPrice: 350,
        menuScheduleId: null,
      }),
    ],
    [],
    []
  );
  assert.deepEqual(sections[0].packages[0].price, {
    type: "bundle",
    bundlePrice: 1499,
    bundleMaxCap: 4,
    bundleExtraHeadPrice: 350,
  });
});

test("formatPeso adds thousands separators with no decimals", () => {
  assert.equal(formatPeso(378), "378");
  assert.equal(formatPeso(1499), "1,499");
});
