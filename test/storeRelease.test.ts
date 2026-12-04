import test from "node:test";
import assert from "node:assert/strict";
import {
  compareVersions,
  modeReleased,
  refreshStoreVersion,
  resetStoreVersionForTests,
  storeVersion,
} from "../src/services/storeRelease.ts";
import { visibleCatalog } from "../src/routes/content.ts";

// What each released build sends (app/services/categoryService.ts).
const INCLUDE_1_0_15 = "coming_soon,daily_analysis";
const INCLUDE_1_0_16 = "coming_soon,daily_analysis,scale";
const INCLUDE_1_0_17 = "coming_soon,daily_analysis,scale,draw";
const INCLUDE_1_1_0 = "coming_soon,daily_analysis,scale,draw,scenario";

const categories = [
  { id: "love", groupId: "know_me_well", isListed: true, comingSoon: false, coinsRequired: 0 },
  { id: "draw", groupId: "draw", isListed: true, comingSoon: false, coinsRequired: 1 },
  { id: "daily", groupId: "daily_analysis", isListed: true, comingSoon: false, coinsRequired: 0 },
  {
    id: "scenario",
    groupId: "scenario",
    isListed: true,
    comingSoon: false,
    coinsRequired: 2,
    recentlyAdded: true,
  },
];
const groups = [{ id: "know_me_well" }, { id: "draw" }, { id: "daily_analysis" }, { id: "scenario" }];

const ids = (catalog: { categories: any[] }) => catalog.categories.map((c) => c.id);
const groupIds = (catalog: { groups: any[] }) => catalog.groups.map((g) => g.id);

test("compareVersions orders dotted versions", () => {
  assert.ok(compareVersions("1.1.0", "1.0.17") > 0);
  assert.ok(compareVersions("1.0.17", "1.1.0") < 0);
  assert.equal(compareVersions("1.1", "1.1.0"), 0);
  assert.ok(compareVersions("1.10.0", "1.9.9") > 0);
  assert.ok(compareVersions("2.0", "1.99.99") > 0);
});

test("modeReleased: only once the store serves the mode's first version", () => {
  assert.equal(modeReleased("scenario", null), false);
  assert.equal(modeReleased("scenario", "1.0.17"), false);
  assert.equal(modeReleased("scenario", "1.1.0"), true);
  assert.equal(modeReleased("scenario", "1.2.3"), true);
  assert.equal(modeReleased("some_old_mode", null), true);
});

test("while 1.1.0 is in review, old builds don't see the scenario at all", () => {
  for (const include of [INCLUDE_1_0_15, INCLUDE_1_0_16, INCLUDE_1_0_17, ""]) {
    const catalog = visibleCatalog(categories, groups, include, { scenarioReleased: false });
    assert.ok(!ids(catalog).includes("scenario"), include);
    assert.ok(!groupIds(catalog).includes("scenario"), include);
  }
});

test("1.1.0 always sees the scenario as a normal, priced category", () => {
  for (const scenarioReleased of [false, true]) {
    const catalog = visibleCatalog(categories, groups, INCLUDE_1_1_0, { scenarioReleased });
    const scenario = catalog.categories.find((c) => c.id === "scenario");
    assert.ok(scenario);
    assert.equal(scenario.comingSoon, false);
    assert.equal(scenario.coinsRequired, 2);
    assert.ok(groupIds(catalog).includes("scenario"));
  }
});

test("once 1.1.0 is live, old builds see the scenario (starting it asks them to update)", () => {
  for (const include of [INCLUDE_1_0_15, INCLUDE_1_0_16, INCLUDE_1_0_17]) {
    const catalog = visibleCatalog(categories, groups, include, { scenarioReleased: true });
    const scenario = catalog.categories.find((c) => c.id === "scenario");
    assert.ok(scenario, include);
    assert.equal(scenario.comingSoon, false);
    assert.ok(groupIds(catalog).includes("scenario"), include);
  }
});

test("the other filters are unchanged", () => {
  const veryOld = visibleCatalog(categories, groups, "", { scenarioReleased: true });
  assert.ok(!ids(veryOld).includes("daily"));
  assert.ok(!groupIds(veryOld).includes("daily_analysis"));
  const soon = [{ id: "next", groupId: "draw", isListed: true, comingSoon: true, coinsRequired: 1 }];
  assert.deepEqual(ids(visibleCatalog(soon, groups, "", { scenarioReleased: true })), []);
  const teaser = visibleCatalog(soon, groups, INCLUDE_1_0_16, { scenarioReleased: true }).categories[0];
  assert.equal(teaser.comingSoon, true);
  assert.equal(teaser.coinsRequired, 0);
  const playable = visibleCatalog(soon, groups, INCLUDE_1_0_17, { scenarioReleased: true }).categories[0];
  assert.equal(playable.comingSoon, false);
  const unlisted = [{ id: "x", groupId: "scenario", isListed: false, comingSoon: false }];
  assert.deepEqual(ids(visibleCatalog(unlisted, groups, INCLUDE_1_1_0, { scenarioReleased: true })), []);
});

test("refreshStoreVersion reads Apple's lookup and keeps the last version on failure", async () => {
  resetStoreVersionForTests();
  const ok = (version: string) => async () => ({ ok: true, json: async () => ({ resultCount: 1, results: [{ version }] }) });
  assert.equal(await refreshStoreVersion(ok("1.0.17")), "1.0.17");
  assert.equal(await refreshStoreVersion(async () => ({ ok: false, json: async () => ({}) })), "1.0.17");
  assert.equal(await refreshStoreVersion(async () => { throw new Error("offline"); }), "1.0.17");
  assert.equal(await refreshStoreVersion(async () => ({ ok: true, json: async () => ({ resultCount: 0, results: [] }) })), "1.0.17");
  assert.equal(await refreshStoreVersion(ok("not a version")), "1.0.17");
  assert.equal(await refreshStoreVersion(ok("1.1.0")), "1.1.0");
  resetStoreVersionForTests();
});

test("a lookup that never answered means not released", async () => {
  resetStoreVersionForTests();
  await refreshStoreVersion(async () => { throw new Error("offline"); });
  assert.equal(modeReleased("scenario", null), false);
  resetStoreVersionForTests("1.0.17");
  assert.equal(storeVersion(), "1.0.17");
  resetStoreVersionForTests();
});

test("STORE_VERSION_OVERRIDE pins the version (kill switch)", () => {
  resetStoreVersionForTests("1.1.0");
  process.env.STORE_VERSION_OVERRIDE = "0";
  try {
    assert.equal(storeVersion(), "0");
    assert.equal(modeReleased("scenario"), false);
  } finally {
    delete process.env.STORE_VERSION_OVERRIDE;
    resetStoreVersionForTests();
  }
});
