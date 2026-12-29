import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { startWorld } from "../support/server.js";

test("Alex joins, accepts owner commands, saves a waypoint and exits", async t => {
  const world = await startWorld(t);
  world.command("pause", "Visitor");
  world.command("status");
  await world.until(() => world.messages.some(m => m.includes("paused=false")));
  world.command("pause");
  await world.until(() => world.messages.some(m => m.includes("[alex] paused")));
  world.command("wp set hill");
  await world.until(() => world.messages.some(m => m.includes("waypoint set: hill")));
  const dir = world.cwd + "/data/worlds/";
  const [file] = await readdir(dir);
  const { waypoints: points } = JSON.parse(await readFile(dir + file, "utf8"));
  assert.equal(points.hill.y, 64);
  world.child.kill("SIGINT");
  await world.until(() => world.child.exitCode !== null);
  assert.equal(world.child.exitCode, 0);
});

test("modern hostile mobs are visible to the safety system", async t => {
  const world = await startWorld(t);
  world.command("pause");
  world.mob("cow", { x: 8, y: 64, z: 9 }, 98);
  world.mob("zombie", { x: 8, y: 64, z: 10 });
  world.command("status");
  await world.until(() => world.messages.some(m => m.includes("hostiles=")));
  assert.match(world.messages.find(m => m.includes("hostiles=")), /hostiles=1/);
});

test("owner pause cancels travel in progress and does not report arrival", async t => {
  const world = await startWorld(t);
  world.command("pause");
  world.command("wp set camp");
  await world.until(() => world.messages.some(m => m.includes("waypoint set")));
  world.teleport({ x: -9.5, y: 64, z: 8.5 });
  await world.until(() => world.position.x < -9);
  world.command("wp goto camp");
  await world.until(() => world.position.x > -8);
  world.command("pause");
  await world.until(() => world.messages.filter(m => m.includes("[alex] paused")).length === 2);
  await world.until(() => world.output.includes("CANCELLED"));
  world.command("status");
  await world.until(() => world.messages.some(m => m.includes("paused=true")));
  assert.ok(world.position.x < 0);
  assert.equal(world.messages.some(m => m.includes("moved to waypoint")), false);
});

test("torch placement verifies non-solid blocks and avoids the bot's feet", async t => {
  const world = await startWorld(t);
  world.command("pause");
  world.command("wp set home");
  await world.until(() => world.messages.some(m => m.includes("waypoint set")));
  world.slot(36, "torch", 2);
  world.client.write("update_time", { age: 15000n, time: 15000n });
  let placed;
  world.client.on("block_place", packet => {
    placed = { ...packet.location, y: packet.location.y + 1 };
    world.block(placed, "torch");
    world.slot(36, "torch", 1);
  });
  world.command("tick");
  await world.until(() => world.output.includes("place_block=OK"));
  assert.equal(placed.y, 64);
  assert.ok(placed.x !== 8 || placed.z !== 8);
});

test("Alex autonomously mines a log, receives its drop and tracks the inventory", async t => {
  const world = await startWorld(t);
  const target = { x: 10, y: 64, z: 8 };
  world.block(target, "oak_log");
  const digs = [];
  world.client.on("block_dig", packet => {
    digs.push(packet);
    if (packet.status !== 2) return;
    world.block(packet.location, "air");
    world.slot(36, "oak_log", 1);
  });
  await world.until(() => world.output.includes("mine_block=OK"), 12000);
  assert.deepEqual(digs.filter(d => d.status === 2).map(d => d.location), [target]);
  world.command("pause");
  world.command("inv");
  await world.until(() => world.messages.some(m => m.includes("oak_log x1")));
  assert.ok(world.messages.some(m => m.startsWith("/tell Owner") && m.includes("oak_log x1")));
});

test("Alex crafts from logs, operates its table and opens its own chest", async t => {
  const world = await startWorld(t);
  const { scriptedWorld } = await import("../support/protocol-world.js");
  const fixture = scriptedWorld(world);
  fixture.give("oak_log", 8);
  await world.until(() => world.output.includes("inspect_chest=OK"), 30000);
  assert.ok(fixture.inventory.some(i => i?.name === "wooden_pickaxe"));
  assert.equal(fixture.stats.placed, 2);
  assert.ok(fixture.stats.crafts >= 5);
  assert.ok(fixture.stats.opens >= 3);
  assert.doesNotMatch(world.output, /UNKNOWN_ERROR|NO_RECIPE|TIMEOUT/);
});

test("threats interrupt ongoing work, trigger flight and leave the loop responsive", async t => {
  const world = await startWorld(t);
  world.mob("creeper", { x: 8.5, y: 64, z: 11 });
  await world.until(() => world.output.includes("flee_hostiles=OK"), 10000);
  assert.ok(Math.hypot(world.position.x - 8.5, world.position.z - 11) > 10);
  world.command("pause");
  await world.until(() => world.messages.some(m => m.includes("[alex] paused")));
});

test("Alex equips armor, keeps an occupied off-hand and records durability", async t => {
  const world = await startWorld(t);
  world.slot(9, "iron_chestplate", 1);
  world.slot(10, "shield", 1);
  world.slot(45, "totem_of_undying", 1);
  await world.until(() => world.output.includes("equip_gear=OK"));
  world.command("gear");
  await world.until(() => world.messages.some(m => m.includes("torso=iron_chestplate(240)")));
  assert.match(world.messages.find(m => m.includes("torso=")), /off-hand=totem_of_undying/);
});

test("food consumption happens before work and the menu stays responsive", async t => {
  const world = await startWorld(t);
  const { scriptedWorld } = await import("../support/protocol-world.js");
  const fixture = scriptedWorld(world);
  fixture.give("pufferfish");
  fixture.give("bread");
  world.health(10, 12);
  await world.until(() => world.output.includes("eat_food=OK"));
  assert.equal(fixture.stats.snacks, 1);
  assert.ok(fixture.inventory.some(i => i?.name === "pufferfish"));
  world.command("status");
  await world.until(() => world.messages.some(m => m.includes("food=20")));
});
