import test from "node:test";
import assert from "node:assert/strict";
import { Vec3 } from "vec3";
import { simulation } from "./support/simulation.js";
import { buildAutonomyPlan } from "../src/runtime/autonomy.js";
import { recordResults } from "../src/runtime/objectives.js";
import { rememberStation } from "../src/runtime/memory.js";
import { inspectStructure, shelterAt, workOnStructure } from "../src/runtime/builds.js";
import { digRisk } from "../src/minecraft/mining.js";

test("empty inventory to workshop, shelter, armor and diamond tools using real recipe costs", () => {
  const sim = simulation();
  sim.seed();
  for (let i = 0; i < 230; i++) {
    sim.step();
    if (i % 25 === 0) sim.state.area = JSON.parse(JSON.stringify(sim.state.area));
  }
  const { area } = sim.state;
  assert.equal(area.chests.length, 1);
  assert.equal(area.stations.length, 2);
  assert.deepEqual(area.stations.map(s => s.name).sort(), ["crafting_table", "furnace"]);
  assert.equal(sim.inventory.diamond_pickaxe, 1);
  assert.equal(sim.inventory.bread, 6);
  assert.equal(sim.equipped["off-hand"].name, "shield");
  for (const slot of ["head", "torso", "legs", "feet"]) assert.match(sim.equipped[slot].name, /^iron_/);
  assert.equal(area.structures[0].confirmed, 47);
  assert.equal(area.structures[0].status, "complete");
  assert.ok(area.milestones.shelter);
  assert.ok(area.milestones.diamond);
  assert.ok(area.history.length <= 30);
});

test("Cave Dweller makes the missing crafting table before a shield", () => {
  const sim = simulation({
    iron_pickaxe: 1, iron_ingot: 20, torch: 40, bread: 16, furnace: 1,
    coal: 40, oak_planks: 12, stick: 4
  }, "cave_dweller");
  sim.bot.entity.position.y = 35;
  sim.put(new Vec3(1, 35, 0), "air");
  for (const name of ["home_core", "mine_branch_alpha", "mine_branch_beta"]) {
    sim.state.waypoints[name] = { x: 0, y: 35, z: 0, dimension: "overworld" };
  }
  assert.equal(sim.step().actions[0].item, "crafting_table");
  assert.equal(sim.step().actions[0].item, "shield");
  assert.equal(sim.step().actions[0].type, "equip_gear");
});

test("reserves stored items before mining replacements", () => {
  const sim = simulation();
  sim.step();
  const pos = new Vec3(1, 64, 0);
  sim.put(pos, "chest");
  rememberStation(sim.state.area, "chest", pos);
  const chest = sim.state.area.chests[0];
  chest.items = { wooden_pickaxe: 1, apple: 4 };
  chest.checkedAt = Date.now();
  assert.equal(sim.step().actions[0].type, "retrieve_items");
  assert.equal(sim.inventory.apple, 4);
  assert.equal(sim.step().actions[0].type, "retrieve_items");
  assert.equal(sim.inventory.wooden_pickaxe, 1);
});

test("unreachable logs cool down while Alex tries other trees", () => {
  const sim = simulation();
  sim.step();
  sim.put(new Vec3(2, 64, 0), "oak_log");
  sim.put(new Vec3(4, 64, 0), "birch_log");
  const first = buildAutonomyPlan(sim.bot, sim.state);
  assert.equal(first.actions[0].block, "oak_log");
  recordResults(sim.state.area, first, [{ ok: false, reasonCode: "NO_PATH" }]);
  assert.equal(sim.step().actions[0].block, "birch_log");
  assert.equal(sim.state.area.current.failures, 1);
});

test("structure inspection schedules repairs, respects obstructions and ignores unloaded chunks", () => {
  const sim = simulation({ cobblestone: 4 });
  const s = shelterAt(new Vec3(0, 64, -5));
  for (const target of s.blocks) {
    target.name ??= "cobblestone";
    sim.put(target, target.name);
  }
  inspectStructure(sim.bot, s);
  assert.equal(s.status, "complete");
  const target = s.blocks[3];
  sim.put(target, "air");
  const next = workOnStructure({
    bot: sim.bot, area: sim.state.area, inv: { items: sim.inventory },
    shop: { count: name => sim.inventory[name] ?? 0 }
  }, s);
  assert.equal(s.status, "repair");
  assert.deepEqual(next.actions[0].position, { x: target.x, y: target.y, z: target.z });
  sim.put(target, "chest");
  inspectStructure(sim.bot, s);
  assert.equal(s.status, "obstructed");
  assert.equal(s.confirmed, 46);
  inspectStructure({ blockAt: () => null }, s);
  assert.equal(s.confirmed, 46);
});

test("digging rejects paths below Alex, through liquid, or under falling blocks", () => {
  const { bot, put } = simulation();
  assert.ok(digRisk(bot, new Vec3(0, 63, 0)));
  const pos = new Vec3(2, 64, 0);
  assert.equal(digRisk(bot, pos), null);
  put(pos.offset(1, 0, 0), "lava");
  assert.ok(digRisk(bot, pos));
  put(pos.offset(1, 0, 0), "air");
  put(pos.offset(0, 1, 0), "gravel");
  assert.ok(digRisk(bot, pos));
});

test("manual and disabled autonomy never claim an objective", () => {
  const { bot, state } = simulation();
  state.goalMode = "manual";
  assert.equal(buildAutonomyPlan(bot, state), null);
  state.goalMode = "auto";
  state.autonomyEnabled = false;
  assert.equal(buildAutonomyPlan(bot, state), null);
  assert.equal(state.area.current, null);
});
