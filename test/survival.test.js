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
