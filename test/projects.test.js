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
  assert.ok(!plant.actions[0].dry);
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

test("a food shortage can start a small dry garden away from protected sites", () => {
  const sim = simulation({ wooden_pickaxe: 1, wooden_hoe: 1, wheat_seeds: 6 });
  const { bot, state, put } = sim;
  sim.step();
  state.area.quarry = { entrance: { x: -5, y: 64, z: 0 }, route: [], status: "finished" };
  for (let i = 0; i < 4; i++) {
    const plan = buildAutonomyPlan(bot, state);
    const [action] = plan.actions;
    assert.equal(action.type, "plant");
    assert.ok(action.dry);
    assert.notEqual(action.position.x, -5);
    put(action.position, "wheat");
    put({ ...action.position, y: 63 }, "farmland");
    recordResults(state.area, plan, [{ ok: true, reasonCode: "OK" }]);
  }
  assert.ok(state.area.garden.every(p => p.dry));
  assert.notEqual(buildAutonomyPlan(bot, state).actions[0].type, "plant");
  bot.food = 5;
  assert.match(buildAutonomyPlan(bot, state).summary, /Conserve hunger/);
  state.waitingForHarvest -= 121000;
  assert.equal(buildAutonomyPlan(bot, state).actions[0].type, "survey");
});

test("dry crops require light and spare food takes priority over planting the last root", () => {
  const sim = simulation({ wooden_pickaxe: 1, wooden_hoe: 1, carrot: 1 });
  sim.step();
  sim.bot.food = 10;
  assert.notEqual(buildAutonomyPlan(sim.bot, sim.state).actions[0].type, "plant");
  sim.inventory.wheat_seeds = 1;
  const original = sim.bot.blockAt;
  sim.bot.blockAt = p => ({ ...original(p), skyLight: 4 });
  assert.notEqual(buildAutonomyPlan(sim.bot, sim.state).actions[0].type, "plant");
  sim.bot.blockAt = p => ({ ...original(p), skyLight: 15 });
  assert.equal(buildAutonomyPlan(sim.bot, sim.state).actions[0].crop, "wheat");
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

test("builds a working gate, lights routes and saves a kit it can actually retrieve after inventory loss", async () => {
  const { recordSurvey } = await import("../src/runtime/resources.js");
  const sim = simulation();
  sim.seed();
  sim.put(new Vec3(6, 64, 5), "hay_block");
  for (let i = 0; i < 320; i++) {
    const [action] = sim.step().actions;
    if (action.type === "survey") recordSurvey(sim.bot, sim.state.area, action.sector);
  }
  const area = sim.state.area;
  assert.equal(Object.keys(area.sectors).length, 24);
  assert.equal(area.structures.filter(s => s.id.startsWith("beacon_") && s.status === "complete").length, 5);
  assert.deepEqual(area.chests[0].items, { stone_pickaxe: 1, torch: 8, bread: 3 });
  assert.ok(area.milestones.kit);
  const hut = area.structures[0];
  assert.equal(hut.gate.open, true);
  sim.bot.time.timeOfDay = 12000;
  assert.equal(sim.step().actions[0].type, "move_to");
  assert.equal(area.current.why, "Sunset.");
  assert.equal(sim.step().actions[0].open, false);
  assert.equal(hut.gate.open, false);
  sim.bot.time.timeOfDay = 15000;
  const count = area.stats.ok;
  assert.equal(sim.step().actions[0].type, "wait");
  assert.equal(area.stats.ok, count, "a night spent waiting is not another completed action");
  sim.bot.time.timeOfDay = 2000;
  assert.equal(sim.step().actions[0].open, true);
  for (const name of Object.keys(sim.inventory)) delete sim.inventory[name];
  for (const slot of Object.keys(sim.equipped)) delete sim.equipped[slot];
  const retrieved = [];
  for (let i = 0; i < 6; i++) {
    const [action] = sim.step().actions;
    if (action.type === "retrieve_items") retrieved.push(action.item);
  }
  assert.deepEqual(retrieved, ["bread", "stone_pickaxe", "torch"]);
  assert.ok(sim.inventory.stone_pickaxe);
  assert.ok(sim.inventory.bread);
});

test("Alex waits out a zombie at the workbench instead of repeatedly approaching it after escape", () => {
  const { bot, state, put, step } = simulation({ wheat: 3 });
  step();
  const pos = new Vec3(0, 64, 1);
  put(pos, "crafting_table");
  rememberStation(state.area, "crafting_table", pos);
  bot.entity.position.x = 13;
  bot.entities[11] = { name: "zombie", position: pos.clone() };
  const hold = step();
  assert.equal(hold.actions[0].type, "wait");
  assert.match(hold.summary, /zombie/);
  delete bot.entities[11];
  assert.equal(step().actions[0].item, "bread");
});

test("an interrupted stone build can use available planks and records the replacement", () => {
  const sim = simulation({ birch_planks: 2 });
  const structure = shelterAt(new Vec3(0, 64, -5));
  for (const block of structure.blocks) {
    block.name ??= "cobblestone";
    sim.put(block, block.name);
  }
  inspectStructure(sim.bot, structure);
  sim.put(structure.blocks[0], "air");
  const next = workOnStructure({
    bot: sim.bot, area: sim.state.area, inv: { items: sim.inventory },
    shop: { count: name => sim.inventory[name] ?? 0 }
  }, structure);
  assert.equal(next.actions[0].block, "birch_planks");
  sim.put(next.actions[0].position, "birch_planks");
  inspectStructure(sim.bot, structure);
  assert.equal(structure.status, "complete");
});

test("recovery waits out unsafe sites, limits approach attempts and only targets lost items", () => {
  const sim = simulation();
  sim.step();
  const { bot, state, put } = sim;
  const death = { x: 15, y: 64, z: 0, at: Date.now(), attempts: 0, carried: { iron_pickaxe: 1 } };
  state.area.lastDeath = death;
  const plan = () => buildAutonomyPlan(bot, state);
  put({ ...death, x: 14 }, "lava");
  assert.notEqual(plan().objective, "recover");
  put({ ...death, x: 14 }, "air");
  bot.entities[1] = { name: "creeper", position: new Vec3(15, 64, 0) };
  assert.notEqual(plan().objective, "recover");
  delete bot.entities[1];
  assert.equal(death.attempts, 0);
  const approach = plan();
  assert.equal(approach.objective, "recover");
  recordResults(state.area, approach, [{ ok: true, reasonCode: "OK" }]);
  assert.equal(death.attempts, 1);
  death.attempts = 2;
  assert.notEqual(plan().objective, "recover");
  bot.entity.position.x = 14;
  bot.entities[1] = { name: "item", id: 1, position: new Vec3(15, 64, 0), getDroppedItem: () => ({ name: "dirt" }) };
  bot.entities[2] = { name: "item", id: 2, position: new Vec3(16, 64, 0), getDroppedItem: () => ({ name: "iron_pickaxe" }) };
  assert.equal(plan().actions[0].entityId, 2);
  delete bot.entities[2];
  assert.notEqual(plan().objective, "recover");
});

test("recovery skips a retained inventory and only seeks the missing part of a stack", () => {
  const sim = simulation({ bread: 2, iron_pickaxe: 1 });
  sim.step();
  const { bot, state, equipped } = sim;
  equipped.head = { name: "iron_helmet", count: 1 };
  const death = { x: 15, y: 64, z: 0, at: Date.now(), attempts: 0,
    carried: { iron_pickaxe: 1, iron_helmet: 1, bread: 2 } };
  state.area.lastDeath = death;
  assert.notEqual(buildAutonomyPlan(bot, state).objective, "recover");
  assert.equal(death.done, true);
  assert.equal(death.attempts, 0);
  state.area.lastDeath = { ...death, done: false, carried: { iron_pickaxe: 1, bread: 4 } };
  bot.entity.position.x = 14;
  for (const [id, name] of [[1, "iron_pickaxe"], [2, "bread"]]) {
    bot.entities[id] = { name: "item", id, position: new Vec3(15, 64, 0), getDroppedItem: () => ({ name }) };
  }
  assert.equal(buildAutonomyPlan(bot, state).actions[0].entityId, 2);
  sim.inventory.bread = 4;
  assert.notEqual(buildAutonomyPlan(bot, state).objective, "recover");
  assert.ok(state.area.milestones.recover);
});

test("supply batches respect the shortfall, available ingredients and compatible recipes", () => {
  const sim = simulation({ coal: 1, charcoal: 2, stick: 5, bread: 6, wheat: 12,
    oak_planks: 3, spruce_planks: 5, crafting_table: 1 });
  const { area } = sim.state;
  sim.step();
  const request = (item, count) => {
    area.stock = { item, count, startedAt: Date.now() };
    const action = sim.step().actions[0];
    assert.equal(action.item, item);
    return action.count;
  };
  assert.equal(request("torch", 32), 8);
  assert.equal(sim.inventory.coal, 1);
  assert.equal(sim.inventory.charcoal, undefined);
  assert.equal(request("stick", 32), 8);
  assert.equal(sim.inventory.spruce_planks, 1);
  assert.equal(request("bread", 7), 1);
  assert.equal(request("bread", 32), 3);
  assert.equal(sim.inventory.wheat, undefined);
});

test("one-shot supply goals include stored stock and give way to other projects if a resource is absent", () => {
  const sim = simulation({ coal: 2, stick: 2, bread: 6 });
  const { area } = sim.state;
  sim.step();
  const pos = new Vec3(1, 64, 0);
  sim.put(pos, "chest");
  rememberStation(area, "chest", pos);
  area.chests[0].checkedAt = Date.now();
  area.chests[0].items = { torch: 8 };
  area.stock = { item: "torch", count: 12, startedAt: Date.now() };
  assert.equal(sim.step().actions[0].type, "craft_item");
  sim.step();
  assert.ok(area.stock.completedAt);
  assert.equal(area.stock.progress, 12);
  area.stock = { item: "spruce_log", count: 64, startedAt: Date.now() };
  sim.put(new Vec3(2, 64, 0), "birch_log");
  assert.notEqual(sim.step().objective, "stock_spruce_log");
  assert.equal(area.stock.waiting, true);
});

test("many unreachable targets from the same spot trigger a shared cooldown until Alex moves", async () => {
  const { trackMovement } = await import("../src/runtime/objectives.js");
  const sim = simulation();
  sim.step();
  const fail = { type: "mine_block", ok: false, reasonCode: "NO_PATH" };
  const { area } = sim.state;
  for (let n = 0; n < 3; n++) trackMovement(area, sim.bot.entity.position, fail);
  sim.put(new Vec3(5, 64, 0), "oak_log");
  assert.equal(buildAutonomyPlan(sim.bot, sim.state).actions[0].type, "wait");
  sim.bot.entity.position.x = 4;
  assert.equal(buildAutonomyPlan(sim.bot, sim.state).actions[0].block, "oak_log");
  trackMovement(area, sim.bot.entity.position, { type: "mine_block", ok: true, reasonCode: "OK" });
  assert.equal(area.stuck, undefined);
});

test("mixed wood starts satisfy the actual recipe costs without assuming interchangeable partial stacks", () => {
  const layouts = [
    ["oak", "spruce", "birch"],
    ["mangrove", "cherry", "dark_oak", "birch", "jungle", "acacia", "spruce", "oak"]
  ];
  for (const species of layouts) {
    const sim = simulation();
    sim.seed();
    for (let x = -10; x < 10; x++) {
      sim.put(new Vec3(x, 64, -8), species[(x + 10) % species.length] + "_log");
    }
    for (let i = 0; i < 300 && !sim.state.area.milestones.diamond; i++) sim.step();
    assert.equal(sim.inventory.diamond_pickaxe, 1);
    assert.ok(sim.state.area.milestones.shelter);
    assert.ok(sim.state.area.milestones.gate);
    assert.ok(sim.state.area.milestones.iron_chestplate);
  }
});

test("Alex clears ordinary grass for a workshop in a crowded field without clearing planted crops", () => {
  const sim = simulation({ oak_planks: 5, stick: 2, crafting_table: 1 });
  for (let x = -2; x <= 2; x++) {
    for (let z = -2; z <= 2; z++) {
      if (x || z) sim.put(new Vec3(x, 64, z), x === 1 ? "wheat" : "short_grass");
    }
  }
  sim.step();
  const action = sim.step().actions[0];
  assert.equal(action.type, "gather_seeds");
  assert.notEqual(action.position.x, 1);
  assert.equal(sim.step().actions[0].item, "wooden_pickaxe");
  assert.equal(sim.bot.blockAt(new Vec3(1, 64, 0)).name, "wheat");
});

test("shelters favor clear ground and defer if a chest appears during site preparation", async () => {
  const { findSite, planShelter } = await import("../src/runtime/builds.js");
  const sim = simulation({ cobblestone: 64 });
  const home = new Vec3(0, 64, 0);
  for (let x = -12; x <= 12; x += 2) {
    for (let z = -12; z <= 12; z += 2) sim.put(new Vec3(x, 64, z), "short_grass");
  }
  const site = findSite(sim.bot, home);
  assert.ok(site);
  const structure = planShelter(sim.bot, site);
  const ctx = { bot: sim.bot, area: sim.state.area, inv: { items: sim.inventory },
    shop: { count: name => sim.inventory[name] ?? 0 } };
  const action = workOnStructure(ctx, structure).actions[0];
  assert.equal(action.type, "gather_seeds");
  sim.put(action.position, "chest");
  assert.equal(workOnStructure(ctx, structure), null);
  assert.equal(structure.status, "obstructed");
  for (const pos of structure.clearing) sim.put(pos, "air");
  assert.equal(workOnStructure(ctx, structure).actions[0].type, "place_block");
  assert.equal(structure.clearing, undefined);
});

test("Alex finishes a short tree, replants, and recognizes a second generation after reload", () => {
  const sim = simulation();
  const base = new Vec3(6, 64, 0);
  const grow = () => {
    for (let y = 0; y < 4; y++) sim.put(base.offset(0, y, 0), "birch_log");
    sim.put(base.offset(0, 4, 0), "birch_leaves");
  };
  grow();
  sim.step();
  for (let y = 0; y < 4; y++) {
    const next = sim.step().actions[0];
    assert.equal(next.block, "birch_log");
    assert.equal(next.position.y, base.y + y);
  }
  assert.equal(sim.inventory.birch_log, 4);
  assert.equal(digRisk(sim.bot, base.offset(0, -1, 0), sim.state.area), "Tree plot soil");
  sim.inventory.birch_sapling = 1;
  assert.equal(sim.step().actions[0].block, "birch_sapling");
  sim.state.area = JSON.parse(JSON.stringify(sim.state.area));
  grow();
  sim.step();
  const [plot] = sim.state.area.grove;
  assert.equal(plot.cycles, 1);
  assert.equal(plot.status, "grown");
  assert.ok(sim.state.area.milestones.grove);
});

test("tree care skips unsupported trunks and occupied or crowded planting sites", async () => {
  const { saplingFor, tendGrove } = await import("../src/runtime/grove.js");
  const sim = simulation({ oak_sapling: 1 });
  const base = new Vec3(7, 64, 0);
  const home = new Vec3(0, 64, 0);
  const { area } = sim.state;
  const ctx = { bot: sim.bot, area, home, inv: { items: sim.inventory, free: 8 } };
  sim.put(base, "oak_log");
  assert.equal(saplingFor(sim.bot, sim.bot.blockAt(base)), undefined);
  sim.put(base.offset(0, 1, 0), "oak_leaves");
  sim.put(base.offset(1, 0, 0), "oak_log");
  assert.equal(saplingFor(sim.bot, sim.bot.blockAt(base)), undefined);
  const plot = { x: 7, y: 64, z: 0, log: "oak_log", sapling: "oak_sapling", cutAt: Date.now() };
  area.grove.push(plot);
  sim.put(base, "chest");
  assert.equal(tendGrove(ctx), null);
  assert.equal(plot.status, "occupied");
  sim.put(base, "air");
  assert.equal(tendGrove({ ...ctx, home: base }), null);
  sim.put(base.offset(0, 1, 0), "stone");
  assert.equal(tendGrove(ctx), null);
  sim.put(base.offset(0, 1, 0), "air");
  area.structures.push(shelterAt(base));
  assert.equal(tendGrove(ctx), null);
});

test("failed grass drops yield to other projects, even if an old plot is still empty", () => {
  const sim = simulation({ stone_pickaxe: 1, wooden_hoe: 1 });
  sim.step();
  const { area } = sim.state;
  const tile = { x: 5, y: 64, z: 0 };
  area.garden.push({ ...tile, crop: "wheat", status: "empty", harvests: 1 });
  sim.put(new Vec3(5, 63, 0), "farmland");
  for (let x = -6; x <= 6; x++) sim.put(new Vec3(x, 64, 3), "short_grass");
  for (let i = 0; i < 8; i++) assert.equal(sim.step().actions[0].seekSeeds, true);
  assert.ok(area.seedSearch.retryAt > Date.now());
  assert.notEqual(buildAutonomyPlan(sim.bot, sim.state).actions[0].seekSeeds, true);
  sim.inventory.wheat_seeds = 1;
  const action = buildAutonomyPlan(sim.bot, sim.state).actions[0];
  assert.equal(action.type, "plant");
  assert.deepEqual(action.position, tile);
  assert.equal(area.seedSearch, undefined);
});

test("Alex uses a stored seed before searching the shoreline and keeps the last carrot when hungry", () => {
  const sim = simulation({ stone_pickaxe: 1, carrot: 1 });
  sim.step();
  sim.bot.food = 14;
  const chest = new Vec3(1, 64, -1);
  sim.put(chest, "chest");
  rememberStation(sim.state.area, "chest", chest);
  sim.state.area.chests[0].items = { wheat_seeds: 3 };
  sim.state.area.chests[0].checkedAt = Date.now();
  sim.put(new Vec3(6, 63, 0), "water");
  sim.put(new Vec3(4, 64, 1), "short_grass");
  const next = buildAutonomyPlan(sim.bot, sim.state).actions[0];
  assert.equal(next.type, "retrieve_items");
  assert.equal(next.item, "wheat_seeds");
});
