import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openMemory, recordDeath, rememberStation } from "../src/runtime/memory.js";
import { inventorySnapshot, nextEquipmentUpgrade } from "../src/minecraft/inventory.js";

const config = { minecraft: { username: "Alex", host: "localhost", port: 2222 } };
async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), "alex-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test("idle saves coalesce clock ticks while item, project, health and explicit saves stay immediate", async t => {
  const memory = await openMemory(config, await setup(t));
  const area = memory.area("overworld");
  area.stats = { actions: {}, reasons: {}, ok: 0, failed: 0 };
  const pos = { dimension: "overworld", x: 1, y: 65, z: 1, health: 20, day: 1 };
  const read = async () => JSON.parse(await readFile(memory.file, "utf8"));
  const observed = [];
  for (let second = 0; second < 60; second++) {
    area.stats.waitMs = second * 1000;
    memory.data.location = { at: second * 1000, snapshot: { ...pos, timeOfDay: 14000 + 20 * second } };
    await memory.checkpoint(second * 1000);
    observed.push((await read()).dimensions.overworld.stats.waitMs);
  }
  assert.deepEqual([...new Set(observed)], [0, 15000, 30000, 45000]);
  memory.data.inventory = { at: 59000, snapshot: { items: { bread: 4 }, equipment: {}, tools: [] } };
  await memory.checkpoint(59001);
  assert.equal((await read()).inventory.snapshot.items.bread, 4);
  memory.data.location.snapshot.health = 16;
  await memory.checkpoint(59002);
  assert.equal((await read()).location.snapshot.health, 16);
  area.current = { id: "garden" };
  await memory.checkpoint(59003);
  assert.equal((await read()).dimensions.overworld.current.id, "garden");
  area.stats.waitMs = 59500;
  await memory.save();
  assert.equal((await read()).dimensions.overworld.stats.waitMs, 59500);
});

test("world records persist in order and isolate dimensions, accounts and servers", async t => {
  const dir = await setup(t);
  const memory = await openMemory(config, dir);
  const area = memory.area("overworld");
  const writes = [];
  for (let x = 1; x <= 10; x++) {
    rememberStation(area, "chest", { x, y: 60, z: 10 });
    writes.push(memory.save());
  }
  await Promise.all(writes);
  const loaded = await openMemory(config, dir);
  assert.equal(loaded.area("overworld").chests.length, 10);
  assert.deepEqual(loaded.area("nether").chests, []);
  for (const changes of [{ username: "Other" }, { port: 12345 }]) {
    const other = await openMemory({ minecraft: { ...config.minecraft, ...changes } }, dir);
    assert.deepEqual(other.area("overworld").chests, []);
  }
});

test("legacy waypoints migrate once and corrupt memory is never silently overwritten", async t => {
  const dir = await setup(t);
  await writeFile(join(dir, "waypoints.json"), JSON.stringify({ home: { x: 1, y: 64, z: -2, dimension: "overworld" } }));
  const memory = await openMemory(config, dir);
  assert.equal(memory.data.waypoints.home.x, 1);
  const other = await openMemory({ ...config, worldId: "next" }, dir);
  assert.deepEqual(other.data.waypoints, {});
  await writeFile(memory.file, "{");
  await assert.rejects(openMemory(config, dir), /Repair or move/);
  assert.equal(await readFile(memory.file, "utf8"), "{");
});

test("malformed nested world records are rejected before Alex can act on them", async t => {
  const dir = await setup(t);
  const memory = await openMemory(config, dir);
  const area = memory.area("overworld");
  for (const [key, value] of [
    ["chests", [{ name: "chest", x: 0, y: 64, z: 0, items: { torch: -1 } }]],
    ["structures", [{ id: "shelter", label: "Shelter", blocks: [null] }]],
    ["garden", [{ x: 0, y: 64, z: 0, crop: "bad_crop" }]],
    ["resources", [null]],
    ["stats", {}]
  ]) {
    const saved = area[key];
    area[key] = value;
    const text = JSON.stringify(memory.data);
    await writeFile(memory.file, text);
    await assert.rejects(openMemory(config, dir), /Repair or move/);
    assert.equal(await readFile(memory.file, "utf8"), text);
    area[key] = saved;
  }
});

test("a named LAN world follows changing ports but stays tied to the bot account", async t => {
  const dir = await setup(t);
  const cfg = { ...config, worldId: "My local save" };
  const memory = await openMemory(cfg, dir);
  memory.area("overworld").anchor = { x: 12, y: 64, z: 5 };
  await memory.save();
  const withSettings = changes => openMemory({ ...cfg, minecraft: { ...cfg.minecraft, ...changes } }, dir);
  assert.equal((await withSettings({ port: 31234 })).area("overworld").anchor.x, 12);
  assert.equal((await withSettings({ username: "Other" })).area("overworld").anchor, undefined);
});

test("death records preserve negative coordinates and dimension", async t => {
  const memory = await openMemory(config, await setup(t));
  const pick = { name: "iron_pickaxe", count: 1 };
  memory.data.inventory = { snapshot: {
    items: { iron_pickaxe: 1, apple: 4 },
    equipment: { hand: pick, head: { name: "iron_helmet", count: 1 } }
  } };
  recordDeath({ entity: { position: { x: -0.5, y: 12, z: 4 } }, game: { dimension: "nether" } }, memory);
  assert.equal(memory.data.deaths, 1);
  assert.equal(memory.data.waypoints.last_death.x, -1);
  assert.equal(memory.area("nether").lastDeath.y, 12);
  assert.deepEqual(memory.area("nether").lastDeath.carried, { iron_pickaxe: 1, apple: 4, iron_helmet: 1 });
  assert.equal(memory.area("overworld").lastDeath, null);
});

test("inventory aggregates stacks and chooses real upgrades without displacing special gear", () => {
  const items = [
    { name: "bread", count: 40 }, { name: "bread", count: 15 },
    { name: "iron_chestplate", count: 1, maxDurability: 240, durabilityUsed: 40 },
    { name: "iron_helmet", count: 1 }, { name: "diamond_helmet", count: 1, enchants: [{ name: "binding_curse" }] },
    { name: "shield", count: 1 }
  ];
  const bot = {
    inventory: { items: () => items, slots: { head: { name: "leather_helmet" }, torso: { name: "elytra" }, "off-hand": { name: "totem_of_undying" } } },
    getEquipmentDestSlot: key => key, registry: { foodsByName: { bread: { foodPoints: 5 } } }
  };
  const snapshot = inventorySnapshot(bot);
  assert.equal(snapshot.food, 55);
  assert.equal(snapshot.items.bread, 55);
  assert.equal(snapshot.tools[0].uses, 200);
  assert.equal(nextEquipmentUpgrade(bot).item, "iron_helmet");
  bot.inventory.slots.head = { name: "iron_helmet" };
  assert.equal(nextEquipmentUpgrade(bot), null);
  delete bot.inventory.slots["off-hand"];
  assert.equal(nextEquipmentUpgrade(bot).slot, "off-hand");
});

test("equipment care upgrades weak armor and keeps enchanted gear or a healthy shield in place", async () => {
  const { needsProtection } = await import("../src/minecraft/inventory.js");
  const shield = used => ({ name: "shield", maxDurability: 336, durabilityUsed: used });
  const slots = {
    head: { name: "leather_helmet" }, feet: { name: "diamond_boots" },
    legs: { name: "chainmail_leggings", enchants: [{ name: "protection" }] },
    "off-hand": shield(10)
  };
  const bot = {
    inventory: { items: () => [{ ...shield(0), slot: 9 }, { name: "iron_leggings", slot: 10 }], slots },
    getEquipmentDestSlot: key => key
  };
  assert.equal(needsProtection(bot, "head"), true);
  assert.equal(needsProtection(bot, "feet"), false);
  assert.equal(needsProtection(bot, "legs"), false);
  assert.equal(needsProtection(bot, "off-hand"), false);
  assert.equal(nextEquipmentUpgrade(bot), null);
  slots["off-hand"] = shield(331);
  assert.equal(needsProtection(bot, "off-hand"), true);
  assert.equal(nextEquipmentUpgrade(bot).sourceSlot, 9);
  slots["off-hand"] = { name: "totem_of_undying" };
  assert.equal(nextEquipmentUpgrade(bot), null);
});
