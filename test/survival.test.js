import test from "node:test";
import assert from "node:assert/strict";
import { Vec3 } from "vec3";
import minecraftData from "minecraft-data";
import { findBestFoodItem, findNearbyHostiles, needsEscape } from "../src/minecraft/survival.js";
import { executeActions, safeChat } from "../src/minecraft/actions.js";

const registry = minecraftData("1.20.4");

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
