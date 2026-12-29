import test from "node:test";
import assert from "node:assert/strict";
import { Vec3 } from "vec3";
import { simulation } from "./support/simulation.js";
import { foundation, hasFloor } from "../src/minecraft/foundation.js";
import { digRisk } from "../src/minecraft/mining.js";
import { nearbyPlacement } from "../src/minecraft/placement.js";
import { findSite, planShelter, inspectStructure, workOnStructure } from "../src/runtime/builds.js";

const home = new Vec3(0, 64, 0);
const center = new Vec3(0, 64, -4);
const hole = center.offset(-1, -1, 0);

test("a bot standing on farmland places a chest on the neighboring grass", () => {
  const { bot, put } = simulation();
  bot.entity.position = new Vec3(0.5, 63.9375, 0.5);
  put(new Vec3(0, 63, 0), "farmland");
  put(home, "wheat");
  const target = nearbyPlacement(bot, "chest");
  assert.equal(target.y, 64);
  assert.equal(target.distanceTo(home), 1);
});

test("shelters prefer a level site, avoid the quarry, and can prepare shallow dips", () => {
  const { bot, state, put } = simulation();
  assert.ok(findSite(bot, home).equals(center));
  put(hole, "air");
  assert.ok(!findSite(bot, home).equals(center));
  const site = findSite(bot, home);
  state.area.quarry = { entrance: site, route: [] };
  assert.ok(!findSite(bot, home, state.area).equals(site));
  const build = planShelter(bot, center);
  assert.equal(build.blocks.length, 48);
  assert.equal(build.blocks[0].foundation, true);
  assert.ok(hole.equals(build.blocks[0]));
  const action = workOnStructure({ bot, area: state.area, inv: { items: { cobblestone: 64 } },
    shop: { count: name => name === "cobblestone" ? 64 : 0 } }, build).actions[0];
  assert.ok(hole.equals(action.position));
  assert.equal(action.floorOnly, true);
  state.area.blocked.push({ ...hole, until: Date.now() + 50000 });
  assert.equal(workOnStructure({ bot, area: state.area }, build), null);
});

test("reject unstable support, large drops, water and extensive earthworks", () => {
  for (const below of ["air", "water", "lava", "gravel", "sand", "oak_leaves", "chest", "magma_block"]) {
    const { bot, put } = simulation();
    put(hole, "air");
    put(hole.offset(0, -1, 0), below);
    assert.ok(foundation(bot, center).unsafe, below);
  }
  const { bot, put } = simulation();
  for (let i = 0; i < 9; i++) put(center.offset(i % 3 - 1, -1, Math.floor(i / 3) - 1), "air");
  assert.ok(foundation(bot, center).unsafe);
  assert.ok(foundation({ blockAt: () => null }, center).unknown);
});

test("the entire interior floor stays protected and a later hole becomes a repair", () => {
  const { bot, put, state } = simulation();
  const hut = planShelter(bot, center);
  for (const block of hut.blocks) {
    block.name ??= "cobblestone";
    put(block, block.name);
  }
  state.area.structures.push(hut);
  inspectStructure(bot, hut);
  assert.equal(hut.status, "complete");
  assert.equal(hasFloor(bot, hut), true);
  const floor = center.offset(0, -1, 0);
  assert.equal(digRisk(bot, floor, state.area), "Part of a build");
  put(floor, "air");
  inspectStructure(bot, hut);
  inspectStructure(bot, hut);
  assert.equal(hut.status, "repair");
  assert.equal(hut.blocks.length, 48);
  assert.equal(hasFloor(bot, hut), false);
  put(floor, "lava");
  assert.equal(workOnStructure({ bot, area: state.area }, hut), null);
  assert.equal(hut.status, "obstructed");
});
