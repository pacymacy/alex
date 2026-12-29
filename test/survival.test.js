import test from "node:test";
import assert from "node:assert/strict";
import { Vec3 } from "vec3";
import minecraftData from "minecraft-data";
import { findBestFoodItem, findNearbyHostiles, needsEscape } from "../src/minecraft/survival.js";
import { executeActions, safeChat } from "../src/minecraft/actions.js";
import { failure } from "../src/minecraft/steps.js";
import { newDimension } from "../src/runtime/memory.js";
import { isBlocked, recordResults } from "../src/runtime/objectives.js";

const registry = minecraftData("1.20.4");

test("safety interruptions keep a gate available, while genuine unsafe actions block the site", async () => {
  const area = newDimension();
  const position = { x: 3, y: 64, z: 1 };
  const plan = { actions: [{ type: "toggle_gate", block: "oak_fence_gate", open: true, position }] };
  const signal = AbortSignal.abort(failure("DANGER_ABORT", "Immediate threat"));
  const results = await executeActions({}, plan.actions, { signal });
  assert.ok(results[0].interrupted);
  recordResults(area, plan, results);
  assert.equal(isBlocked(area, position), false);
  assert.equal(area.stats.safetyStops, 1);
  assert.equal(area.stats.failed, 0);
  const invalid = await executeActions({}, plan.actions, { state: { area } });
  assert.equal(invalid[0].reasonCode, "DANGER_ABORT");
  recordResults(area, plan, invalid);
  assert.equal(isBlocked(area, position), true);
  assert.equal(area.stats.failed, 1);
});

test("food selection avoids poisoning, teleportation and wasted golden apples", () => {
  const items = ["pufferfish", "poisonous_potato", "suspicious_stew", "chicken", "rotten_flesh", "chorus_fruit"];
  const bot = { registry, food: 14, health: 18, inventory: { items: () => items.map(name => ({ name })) } };
  assert.equal(findBestFoodItem(bot), null);
  items.push("golden_apple", "bread", "cooked_beef");
  assert.equal(findBestFoodItem(bot).name, "cooked_beef");
  bot.health = 7;
  assert.equal(findBestFoodItem(bot).name, "golden_apple");
});

test("danger depends on mob, distance, group size and health", () => {
  const position = new Vec3(0, 65, 0);
  const bot = { entity: { position }, health: 20, entities: [
    { name: "zombie", type: "player", position },
    { name: "wolf", type: "mob", position },
    { name: "zombie", type: "mob", position: position.offset(7, 0, 0) }
  ] };
  assert.equal(findNearbyHostiles(bot).length, 1);
  assert.equal(needsEscape(bot), false);
  bot.health = 10;
  assert.equal(needsEscape(bot), true);
  bot.health = 20;
  bot.entities.push({ name: "creeper", type: "hostile", position: position.offset(6, 0, 0) });
  assert.equal(findNearbyHostiles(bot)[0].name, "creeper");
  assert.equal(needsEscape(bot), true);
});

test("chat sends one plain line and blocks server commands", async () => {
  const messages = [];
  const bot = { chat: text => messages.push(text) };
  for (const line of [" /stop", "\n/give", "hello\n/help"]) await safeChat(bot, {}, 0, line);
  assert.deepEqual(messages, ["hello /help"]);
});

test("failed prerequisites prevent later actions from running", async () => {
  const result = await executeActions({ entities: {} }, [{ type: "attack_nearest" }, { type: "set_waypoint", name: "mine" }], {});
  assert.equal(result.length, 1);
  assert.equal(result[0].reasonCode, "NO_TARGET");
});

test("low oxygen takes priority over combat and stops jumping on recovery", async () => {
  const { emergency } = await import("../src/minecraft/survival.js");
  let cleared = false;
  const bot = {
    oxygenLevel: 4, entity: { isInWater: true, position: new Vec3(0, 60, 0) },
    setControlState(control, enabled) {
      assert.equal(control, "jump");
      assert.equal(enabled, true);
      this.oxygenLevel = 18;
    },
    clearControlStates() { cleared = true; }
  };
  const action = emergency(bot);
  assert.equal(action.type, "surface");
  assert.ok((await executeActions(bot, [action], {}))[0].ok);
  assert.ok(cleared);
  assert.equal(emergency(bot), null);
});

test("clocked cancellation stops movement and releases path listeners", async () => {
  const { EventEmitter } = await import("node:events");
  const bot = Object.assign(new EventEmitter(), {
    entity: { position: new Vec3(0, 64, 0) }, pathfinder: { setGoal() {} }
  });
  const result = await executeActions(bot, [{ type: "move_to", x: 10, y: 64, z: 10, timeoutMs: 20 }], {});
  assert.equal(result[0].reasonCode, "TIMEOUT");
  assert.equal(bot.listenerCount("goal_reached"), 0);
  assert.equal(bot.listenerCount("path_update"), 0);
});

test("burning never sends Alex into deep water, magma, a blocked pool or a nearby hostile", async () => {
  const { simulation } = await import("./support/simulation.js");
  const { emergency } = await import("../src/minecraft/survival.js");
  const sim = simulation();
  const pool = new Vec3(4, 63, 0);
  const floor = pool.offset(0, -1, 0);
  const { bot, state, put } = sim;
  bot.entity.metadata = [1];
  put(pool, "water");
  put(floor, "water");
  put(floor.offset(0, -1, 0), "magma_block");
  assert.equal(emergency(bot, state.area), null);
  put(floor, "magma_block");
  assert.equal(emergency(bot, state.area), null);
  put(floor, "stone");
  put(pool.offset(0, 1, 0), "stone");
  assert.equal(emergency(bot, state.area), null);
  put(pool.offset(0, 1, 0), "air");
  state.area.blocked.push({ ...pool, until: Date.now() + 50000 });
  assert.equal(emergency(bot, state.area), null);
  state.area.blocked = [];
  bot.entities[42] = { name: "zombie", position: new Vec3(8, 64, 0) };
  assert.equal(emergency(bot, state.area), null);
  delete bot.entities[42];
  assert.equal(emergency(bot, state.area).type, "cool_off");
  bot.entity.metadata = [0];
  assert.equal(emergency(bot, state.area), null);
});

test("recovery waits stop on disabled regeneration, renewed danger or hunger", async () => {
  const { simulation } = await import("./support/simulation.js");
  const sim = simulation({ oak_log: 3 });
  const { bot, state, step } = sim;
  step();
  bot.health = 8;
  assert.equal(step().objective, "heal");
  state.rest.changedAt -= 16000;
  assert.equal(step().actions[0].type, "craft_item");
  bot.health = 10;
  assert.equal(step().objective, "heal");
  bot.food = 15;
  assert.notEqual(step().objective, "heal");
  bot.food = 20;
  bot.entities[42] = { name: "zombie", position: new Vec3(3, 64, 0) };
  const { buildAutonomyPlan } = await import("../src/runtime/autonomy.js");
  assert.equal(buildAutonomyPlan(bot, state).actions[0].type, "flee_hostiles");
});

test("a dig will not expose lava or magma directly below the target", async () => {
  const { simulation } = await import("./support/simulation.js");
  const { digRisk } = await import("../src/minecraft/mining.js");
  const sim = simulation();
  const target = new Vec3(2, 63, 0);
  for (const hazard of ["lava", "magma_block", "bubble_column"]) {
    sim.put(target.offset(0, -1, 0), hazard);
    assert.ok(digRisk(sim.bot, target, sim.state.area));
  }
});
