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
  world.command("needs");
  await world.until(() => world.messages.some(m => m.includes("Food 0/6") && m.includes("Torches 0/12")));
  world.command("wp set hill");
  await world.until(() => world.messages.some(m => m.includes("waypoint set: hill")));
  const dir = world.cwd + "/data/worlds/";
  const [file] = await readdir(dir);
  const { waypoints: points, activity } = JSON.parse(await readFile(dir + file, "utf8"));
  assert.equal(points.hill.y, 64);
  assert.equal(activity.paused, true);
  assert.equal(activity.safety, true);
  world.command("resume");
  await world.until(async () => !JSON.parse(await readFile(dir + file, "utf8")).activity.paused);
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
  world.command("log wooden_pickaxe");
  await world.until(() => world.messages.some(m => m.includes("craft_item +1 wooden_pickaxe")));
  world.command("log chest");
  await world.until(() => world.messages.some(m => m.includes("place_block -1 chest")));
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

test("Alex replaces a nearly broken chestplate and keeps the old piece in its pack", async t => {
  const world = await startWorld(t);
  world.slot(6, "iron_chestplate", 1, 237);
  world.slot(9, "iron_chestplate", 1, 80);
  world.slot(10, "iron_chestplate", 1);
  await world.until(() => world.output.includes("equip_gear=OK"));
  world.command("gear");
  await world.until(() => world.messages.some(m => m.includes("torso=iron_chestplate(240)")));
  const directory = world.cwd + "/data/worlds/";
  const [file] = await readdir(directory);
  const data = JSON.parse(await readFile(directory + file, "utf8"));
  const saved = data.inventory.snapshot;
  assert.equal(saved.equipment.torso.uses, 240);
  assert.deepEqual(saved.tools.map(item => item.uses).sort((a, b) => a - b), [3, 160]);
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

test("death records a dimension-aware waypoint and Alex can act after respawn", async t => {
  const world = await startWorld(t);
  world.command("pause");
  await world.until(() => world.messages.some(m => m.includes("[alex] paused")));
  await world.respawn({ x: 1.5, y: 64, z: 1.5 });
  await world.until(() => world.output.split("Spawned as").length === 3);
  world.command("wp info last_death");
  await world.until(() => world.messages.some(m => m.includes("last_death @8,64,8 overworld")));
  world.command("wp set after");
  await world.until(() => world.messages.some(m => m.includes("waypoint set: after")));
  const dir = world.cwd + "/data/worlds/";
  const [file] = await readdir(dir);
  const data = JSON.parse(await readFile(dir + file, "utf8"));
  assert.equal(data.deaths, 1);
  assert.equal(data.waypoints.after.x, 1.5);
});

test("after a respawn Alex returns for a lost pickaxe and verifies the pickup", async t => {
  const world = await startWorld(t, {}, { daylight: true });
  world.command("pause");
  await world.until(() => world.messages.some(m => m.includes("[alex] paused")));
  world.slot(9, "iron_pickaxe");
  world.command("tick");
  await world.until(() => world.output.includes("set_waypoint=OK"));
  const dir = world.cwd + "/data/worlds/";
  const [file] = await readdir(dir);
  const saved = async () => JSON.parse(await readFile(dir + file, "utf8"));
  await world.until(async () => (await saved()).inventory.snapshot.items.iron_pickaxe);
  const site = world.position.clone();
  await world.respawn({ x: 1.5, y: 64, z: 1.5 });
  await world.until(() => world.output.split("Spawned as").length === 3);
  world.slot(9, null);
  const drop = site.offset(2, 0.1, 0);
  // The earlier entity belongs to a different item and must not be targeted.
  world.item("gold_ingot", site.offset(-2, 0.1, 0), 97);
  world.item("iron_pickaxe", drop, 98);
  world.command("tick");
  await world.until(() => world.output.includes("Approach the last death site move_to=OK"), 12000);
  world.command("tick");
  await world.until(() => world.position.distanceTo(drop) < 1.2, 8000);
  assert.doesNotMatch(world.output, /collect_drop=OK/);
  world.slot(9, "iron_pickaxe");
  world.client.write("entity_destroy", { entityIds: [98] });
  await world.until(() => world.output.includes("Recover dropped iron_pickaxe collect_drop=OK"));
  await world.until(async () => (await saved()).dimensions.overworld.lastDeath.recovered.iron_pickaxe === 1);
  const data = await saved();
  const death = data.dimensions.overworld.lastDeath;
  assert.equal(death.attempts, 1);
  assert.equal(data.deaths, 1);
  assert.deepEqual(death.carried, { iron_pickaxe: 1 });
  assert.deepEqual(death.recovered, { iron_pickaxe: 1 });
  assert.equal(data.inventory.snapshot.items.iron_pickaxe, 1);
  world.command("recovery");
  await world.until(() => world.messages.some(m => m.includes("iron_pickaxe before x1 targeted pickups x1")));
});

test("Alex stores surplus in its newly installed chest", async t => {
  const world = await startWorld(t);
  const { scriptedWorld } = await import("../support/protocol-world.js");
  const fixture = scriptedWorld(world);
  fixture.give("stone_pickaxe");
  fixture.give("chest");
  fixture.give("coal", 60);
  await world.until(() => world.output.includes("store_items=OK"), 12000);
  const [chest] = fixture.containers.values();
  assert.equal(chest.find(i => i?.name === "coal").count, 36);
  assert.equal(fixture.inventory.find(i => i?.name === "coal").count, 24);
  world.command("chests");
  await world.until(() => world.messages.some(m => m.includes("coal x36")));
  world.command("log coal");
  await world.until(() => world.messages.some(m => m.includes("store_items -36 coal @")));
});

test("Cave Dweller digs and walks down a three-step staircase before marking home", async t => {
  const world = await startWorld(t, {
    autonomy: { personality: { active: "cave_dweller" } },
    personalities: { cave_dweller: { undergroundBaseDepthTarget: 61 } }
  });
  const { scriptedWorld } = await import("../support/protocol-world.js");
  const fixture = scriptedWorld(world);
  fixture.give("stone_pickaxe");
  fixture.give("oak_planks", 16);
  for (let x = 7; x <= 14; x++) {
    for (let y = 59; y <= 63; y++) fixture.setBlock({ x, y, z: 8 }, "stone");
  }
  await world.until(() => world.output.includes("Mark home_core set_waypoint=OK"), 30000);
  assert.equal(Math.floor(world.position.y), 61);
  assert.ok(fixture.stats.digs >= 6);
  assert.equal(fixture.blocks.get("11,60,8"), "stone");
  world.command("wp info home_core");
  await world.until(() => world.messages.some(m => m.includes("home_core @11,61,8")));
});

test("paused Alex records new items without moving or starting any projects", async t => {
  const world = await startWorld(t);
  world.command("pause");
  await world.until(() => world.messages.some(m => m.includes("[alex] paused")));
  const dir = world.cwd + "/data/worlds/";
  const [file] = await readdir(dir);
  const load = async () => JSON.parse(await readFile(dir + file, "utf8"));
  await world.until(async () => (await load()).inventory?.snapshot.free === 36);
  world.slot(9, "torch", 32);
  await world.until(async () => (await load()).inventory?.snapshot.items.torch === 32);
  assert.equal((await load()).dimensions.overworld.current, null);
});

test("Alex harvests ripe wheat and plants seeds in the same farmland", async t => {
  const world = await startWorld(t);
  const { scriptedWorld } = await import("../support/protocol-world.js");
  const scene = scriptedWorld(world);
  scene.setBlock({ x: 9, y: 63, z: 8 }, "farmland");
  scene.setBlock({ x: 9, y: 64, z: 8 }, "wheat", 7);
  await world.until(() => world.output.includes("harvest=OK"));
  await world.until(() => world.output.includes("plant=OK"));
  assert.equal(scene.stats.digs, 1);
  assert.equal(scene.stats.placed, 1);
  assert.equal(scene.inventory.find(i => i?.name === "wheat").count, 1);
  assert.equal(scene.inventory.find(i => i?.name === "wheat_seeds").count, 1);
  world.command("garden");
  await world.until(() => world.messages.some(m => m.includes("growing harvested=1")));
});

test("owner stock targets work without a model, persist across pause and stop on completion", async t => {
  const world = await startWorld(t);
  const { scriptedWorld } = await import("../support/protocol-world.js");
  const scene = scriptedWorld(world);
  world.command("pause");
  await world.until(() => world.messages.some(m => m.includes("[alex] paused")));
  // Two different fuels require two recipes. Each must advance the
  // paused goal independently without waiting for another auto tick.
  scene.give("coal", 1);
  scene.give("charcoal", 1);
  scene.give("stick", 4);
  world.command("stock torch 99");
  await world.until(() => world.messages.some(m => m.includes("1-64")));
  world.command("stock torch 8");
  await world.until(() => world.messages.some(m => m.includes("torch target 8") && m.includes("Paused.")));
  const dir = world.cwd + "/data/worlds/";
  const [file] = await readdir(dir);
  const readStock = async () => JSON.parse(await readFile(dir + file, "utf8")).dimensions.overworld.stock;
  assert.equal((await readStock()).count, 8);
  assert.equal(scene.stats.crafts, 0);
  world.command("tick");
  await world.until(() => world.output.includes("set_waypoint=OK"));
  world.command("tick");
  await world.until(async () => (await readStock()).progress === 4);
  world.command("tick");
  // The target must finish at the final craft even when no further
  // decisions run. A paused bot cannot rely on its next automatic tick.
  await world.until(async () => (await readStock()).completedAt);
  world.command("find torch");
  await world.until(() => world.messages.some(m => m.includes("torch in pack x8")));
  assert.equal(scene.stats.crafts, 2);
  assert.equal((await readStock()).progress, 8);
  const { history } = JSON.parse(await readFile(dir + file, "utf8")).dimensions.overworld;
  assert.equal(history[0].id, "stock_torch");
  assert.equal(history[0].steps, 2);
  assert.equal(history[0].lastStep, "Craft torch");
  assert.equal(history[0].lastResult, "OK");
  assert.ok(!history[0].next);
});

test("Alex closes its own gate at dusk, opens it at dawn and walks out of a roofed shelter", async t => {
  const { openMemory } = await import("../../src/runtime/memory.js");
  const { shelterAt } = await import("../../src/runtime/builds.js");
  const { scriptedWorld } = await import("../support/protocol-world.js");
  const hut = shelterAt({ x: 8, y: 64, z: 8 });
  for (const block of hut.blocks) block.name ??= "cobblestone";
  hut.gate = { x: 8, y: 64, z: 9, name: "oak_fence_gate", open: false };
  const world = await startWorld(t, {}, {
    async prepare(config, cwd) {
      const memory = await openMemory(config, cwd + "/data");
      const area = memory.area("overworld");
      area.structures.push(hut);
      memory.data.waypoints.home = { x: 8, y: 64, z: 13, dimension: "overworld" };
      await memory.save();
    }
  });
  const scene = scriptedWorld(world);
  for (const block of [...hut.blocks, hut.gate]) scene.setBlock(block, block.name);
  await world.until(() => scene.stats.gateToggles === 1);
  world.client.write("update_time", { age: 12100n, time: 12100n });
  await world.until(() => scene.stats.gateToggles === 2);
  assert.ok(world.position.z < 9);
  world.client.write("update_time", { age: 15000n, time: 15000n });
  world.mob("zombie", world.position.offset(3, 0, 0));
  world.client.write("update_time", { age: 25000n, time: 1000n });
  await world.until(() => world.output.includes("Keep the gate closed"));
  assert.equal(scene.stats.gateToggles, 2);
  world.client.write("entity_destroy", { entityIds: [99] });
  await world.until(() => scene.stats.gateToggles === 3);
  world.mob("zombie", world.position.offset(3, 0, 0), 102);
  await world.until(() => world.output.includes("Shut the gate on danger toggle_gate=OK"));
  assert.ok(world.position.z < 9);
  assert.equal(scene.stats.gateToggles, 4);
  world.client.write("entity_destroy", { entityIds: [102] });
  await world.until(() => scene.stats.gateToggles === 5);
  world.command("pause");
  world.command("home");
  await world.until(() => world.messages.some(m => m.includes("arrived home")));
  assert.ok(world.position.z >= 11);
  assert.doesNotMatch(world.output, /NO_PATH/);
});

test("a daytime thunderstorm brings Alex home and ordinary rain allows work again", async t => {
  const world = await startWorld(t);
  world.command("pause");
  await world.until(() => world.messages.some(m => m.includes("[alex] paused")));
  world.command("tick");
  await world.until(() => world.output.includes("set_waypoint=OK"));
  const home = world.position.clone();
  world.teleport(home.offset(10, 0, 0));
  await world.until(() => world.position.distanceTo(home) >= 9);
  world.client.write("game_state_change", { reason: 7, gameMode: 1 });
  world.client.write("game_state_change", { reason: 8, gameMode: 1 });
  world.command("tick");
  await world.until(() => world.output.includes("Storm shelter: return move_to=OK"), 12000);
  assert.ok(world.position.distanceTo(home) < 4);
  world.command("why");
  await world.until(() => world.messages.some(m => m.includes("Thunderstorm.")));
  world.client.write("game_state_change", { reason: 8, gameMode: 0 });
  world.command("tick");
  await world.until(() => world.output.includes("Scout sector 1 survey=OK"), 16000);
});

test("when a hostile corners Alex it raises the equipped shield and drops it promptly on pause", async t => {
  const world = await startWorld(t);
  const uses = [];
  let released = false;
  world.client.on("use_item", packet => uses.push(packet.hand));
  world.client.on("block_dig", packet => { if (packet.status === 5) released = true; });
  world.slot(45, "shield");
  for (const [x, z] of [[7, 8], [9, 8], [8, 7], [8, 9]]) {
    for (const y of [64, 65, 66]) world.block({ x, y, z }, "stone");
  }
  world.mob("skeleton", world.position.offset(4, 0, 0));
  await world.until(() => uses.includes(1), 10000);
  assert.match(world.output, /flee_hostiles=(NO_PATH|TIMEOUT)/);
  world.command("pause");
  await world.until(() => released, 1000);
  await world.until(() => world.messages.some(m => m.includes("[alex] paused")));
});

test("Alex walks to a freshly mined item before its metadata arrives and requires inventory growth", async t => {
  const world = await startWorld(t);
  const log = world.position.offset(6, 0, 0).floored();
  const drop = log.offset(0.5, 0.1, 0.5);
  world.block(log, "oak_log");
  let spawned = false;
  world.client.on("block_dig", ({ status }) => {
    if (status !== 2) return;
    world.block(log, "air");
    world.mob("item", drop);
    spawned = true;
  });
  await world.until(() => spawned && world.position.distanceTo(drop) < 1.2, 12000);
  assert.doesNotMatch(world.output, /mine_block=OK/);
  world.slot(9, "oak_log");
  world.client.write("entity_destroy", { entityIds: [99] });
  await world.until(() => world.output.includes("mine_block=OK"));
  assert.doesNotMatch(world.output, /UNKNOWN_ERROR/);
});
