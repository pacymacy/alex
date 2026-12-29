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

test("Alex starts a waterside plot, harvests only ripe crops and replants", () => {
  const sim = simulation({ wooden_pickaxe: 1, wooden_hoe: 1, wheat_seeds: 2 });
  const { bot, state, put } = sim;
  sim.step();
  put(new Vec3(6, 63, 0), "water");
  const plant = buildAutonomyPlan(bot, state);
  assert.equal(plant.actions[0].type, "plant");
  const pos = plant.actions[0].position;
  recordResults(state.area, plant, [{ ok: true, reasonCode: "OK" }]);
  assert.equal(state.area.garden.length, 1);
  put(pos, "wheat");
  put({ ...pos, y: pos.y - 1 }, "farmland");
  const original = bot.blockAt;
  let age = 3;
  bot.blockAt = p => ({ ...original(p), getProperties: () => ({ age }) });
  assert.notEqual(buildAutonomyPlan(bot, state).actions[0].type, "harvest");
  age = 7;
  const harvest = buildAutonomyPlan(bot, state);
  assert.equal(harvest.actions[0].type, "harvest");
  recordResults(state.area, harvest, [{ ok: true, reasonCode: "OK" }]);
  assert.equal(state.area.garden[0].harvests, 1);
  put(pos, "air");
  assert.deepEqual(buildAutonomyPlan(bot, state).actions[0].position, pos);
});

test("construction batches trips to the quarry and resumes a partially built shelter", () => {
  const sim = simulation();
  sim.seed();
  for (let i = 0; i < 160; i++) sim.step();
  const build = sim.trace.findIndex(s => s.startsWith("Build Field shelter"));
  const quarry = sim.trace.slice(build).join(", ");
  assert.match(quarry, /(?:Collect stone, ){14}/);
  assert.match(quarry, /Build Field shelter 10\/47/);
});

test("safety checks take priority over a multi-step project", () => {
  const sim = simulation();
  sim.seed();
  sim.step();
  const plan = buildAutonomyPlan(sim.bot, sim.state);
  sim.bot.entities = { 2: { name: "creeper", position: new Vec3(4, 64, 0), type: "hostile" } };
  assert.equal(buildAutonomyPlan(sim.bot, sim.state).actions[0].type, "flee_hostiles");
  sim.bot.entities = {};
  assert.equal(buildAutonomyPlan(sim.bot, sim.state).objective, plan.objective);
});

test("Cave Dweller clears headroom before each descent and reaches its base depth", () => {
  const sim = simulation({ wooden_pickaxe: 1, oak_planks: 20, stick: 6 }, "cave_dweller");
  const heights = [];
  for (let i = 0; i < 50 && !sim.state.waypoints.home_core; i++) {
    const old = sim.bot.entity.position;
    const { actions: [action] } = sim.step();
    if (action.type === "mine_block") assert.notEqual(action.position.x, old.x);
    const pos = sim.bot.entity.position;
    heights.push(pos.y);
    assert.ok(old.y - pos.y <= 1);
    assert.equal(sim.bot.blockAt(pos).name, "air");
    assert.equal(sim.bot.blockAt(pos.offset(0, 1, 0)).name, "air");
    assert.equal(sim.bot.blockAt(pos.offset(0, -1, 0)).boundingBox, "block");
  }
  assert.equal(heights.at(-1), 56);
  assert.equal(sim.state.waypoints.home_core.y, 56);
  assert.equal(sim.state.waypoints.surface_entry_main.y, 64);
});

test("Cave Dweller abandons a planned direction when lava borders the cut", () => {
  const sim = simulation({ wooden_pickaxe: 1, oak_planks: 16 }, "cave_dweller");
  sim.step();
  sim.put(new Vec3(2, 63, 0), "lava");
  const next = sim.step().actions[0];
  assert.equal(next.position.z, 1);
});

test("a nearly exhausted pickaxe triggers a spare before more mining", () => {
  const sim = simulation({ wooden_pickaxe: 1, stick: 2, cobblestone: 4, crafting_table: 1 });
  const items = sim.bot.inventory.items;
  sim.bot.inventory.items = () => items().map(i => ({ ...i, durabilityUsed: i.maxDurability - 4 }));
  sim.step();
  const next = sim.step();
  assert.equal(next.objective, "spare");
  assert.equal(next.actions[0].item, "stone_pickaxe");
});
