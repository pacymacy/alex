import test from "node:test";
import assert from "node:assert/strict";
import { Vec3 } from "vec3";
import { simulation } from "./support/simulation.js";
import { validateMemory } from "../src/runtime/memory.js";
import { digRisk } from "../src/minecraft/mining.js";
import { asVec } from "../src/minecraft/steps.js";
import { buildAutonomyPlan } from "../src/runtime/autonomy.js";

function miner() {
  const sim = simulation({
    iron_pickaxe: 1, oak_planks: 24, stick: 8, coal: 20, torch: 48, bread: 16, iron_ingot: 15
  }, "cave_dweller");
  sim.state.personality.policy.undergroundBaseDepthTarget = 59;
  return sim;
}

function reload(state) {
  const data = JSON.parse(JSON.stringify({
    version: 1, deaths: 0, dimensions: { overworld: state.area }, waypoints: state.waypoints
  }));
  validateMemory(data);
  state.waypoints = data.waypoints;
  state.area = data.dimensions.overworld;
}

test("Cave Dweller opens a workshop beside the exit, lights two branches and protects all their floors", () => {
  const { step, state, bot } = miner();
  for (let n = 0; n < 135 && !state.waypoints.mine_branch_beta; n++) {
    step();
    if (n % 7 === 0) reload(state);
  }
  const { area, waypoints } = state;
  const { cave } = area;
  assert.equal(waypoints.home_core.y, 59);
  assert.equal(cave.route.length, 5);
  assert.equal(cave.room.status, "clear");
  assert.ok(area.milestones.workshop);
  assert.equal(cave.lights.length, 1);
  assert.equal(Object.keys(cave.branches).length, 2);
  for (const [name, path] of Object.entries(cave.branches)) {
    assert.equal(path.route.length, 10);
    assert.deepEqual(path.route.at(-1), { x: waypoints[name].x, y: 59, z: waypoints[name].z });
    assert.equal(path.lights.length, 2);
    for (const cell of path.route) {
      assert.ok(digRisk(bot, asVec(cell).offset(0, -1, 0), area));
      assert.ok(["air", "torch"].includes(bot.blockAt(asVec(cell)).name));
    }
  }
  for (const cell of cave.room.cells) {
    assert.ok(digRisk(bot, asVec(cell).offset(0, -1, 0), area));
    assert.equal(bot.blockAt(asVec(cell)).name, cell.name ?? "air");
  }
  step();
  assert.equal(state.personality.stage, "CD-3");
});

test("an obstructed branch defers to the other route and never marks the blocked endpoint", () => {
  const sim = miner();
  sim.put(new Vec3(10, 59, 1), "lava");
  for (let n = 0; n < 110 && !sim.state.waypoints.mine_branch_beta; n++) sim.step();
  const { area, waypoints } = sim.state;
  assert.ok(waypoints.mine_branch_beta);
  assert.equal(waypoints.mine_branch_alpha, undefined);
  assert.equal(area.cave.branches.mine_branch_alpha.status, "obstructed");
  assert.equal(sim.bot.blockAt(new Vec3(10, 59, 0)).name, "stone");
});

test("a player block in the workshop prevents excavation through it", () => {
  const sim = miner();
  sim.put(new Vec3(6, 59, 1), "chest");
  for (let n = 0; n < 60 && !sim.state.waypoints.home_core; n++) sim.step();
  const next = buildAutonomyPlan(sim.bot, sim.state);
  assert.equal(sim.state.area.cave.room.status, "obstructed");
  assert.notEqual(next.actions[0].block, "chest");
  assert.equal(sim.bot.blockAt(new Vec3(6, 59, 1)).name, "chest");
});

test("Cave Dweller defers a surface supply trip at night and resumes in daylight", () => {
  const sim = miner();
  for (let n = 0; n < 135 && !sim.state.waypoints.mine_branch_beta; n++) sim.step();
  const { bot, state, put, inventory } = sim;
  inventory.bread = 0;
  put(new Vec3(8, 64, 10), "hay_block");
  bot.time.timeOfDay = 17000;
  const night = buildAutonomyPlan(bot, state);
  assert.equal(night.actions[0].type, "wait");
  assert.match(night.summary, /daylight/);
  bot.time.timeOfDay = 5000;
  bot.rainState = 1;
  bot.thunderState = 1;
  const storm = buildAutonomyPlan(bot, state);
  assert.equal(storm.actions[0].type, "wait");
  assert.match(storm.summary, /storm/);
  bot.thunderState = 0;
  assert.equal(buildAutonomyPlan(bot, state).actions[0].block, "hay_block");
});
