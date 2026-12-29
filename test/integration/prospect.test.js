import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { startWorld } from "../support/server.js";
import { scriptedWorld } from "../support/protocol-world.js";
import { openMemory, rememberStation } from "../../src/runtime/memory.js";
import { shelterAt } from "../../src/runtime/builds.js";
import { expeditionCamp, supplies } from "../support/expedition.js";

test("the miner opens the next stair before reaching around a corner for ore", async t => {
  const blocks = [];
  const world = await startWorld(t, {}, {
    radius: 2, daylight: true, soilDepth: 2,
    async prepare(config, cwd) {
      const memory = await openMemory(config, cwd + "/data");
      expeditionCamp(memory.area("overworld"), memory.data.waypoints,
        (pos, name) => blocks.push([pos, name]), false);
      await memory.save();
    }
  });
  const scene = scriptedWorld(world);
  for (const [pos, name] of blocks) scene.setBlock(pos, name);
  for (const [name, count] of Object.entries(supplies)) scene.give(name, count);
  // The bottom ore is exposed to air before it has a reachable face.
  for (let y = 59; y <= 61; y++) scene.setBlock({ x: 21, y, z: 7 }, "diamond_ore");
  await world.until(() => scene.inventory.some(i => i?.name === "diamond_pickaxe"), 60000);
  assert.ok(world.position.y >= 63);
  assert.match(world.output, /Climb the marked stairs/);
  assert.doesNotMatch(world.output, /NO_PATH|CANNOT_DIG|DANGER_ABORT/);
});

test("the client digs a marked prospecting staircase and mines a previously sealed iron vein", async t => {
  const hut = shelterAt({ x: 8, y: 64, z: 4 });
  for (const block of hut.blocks) block.name ??= "cobblestone";
  hut.gate = { x: 8, y: 64, z: 5, name: "oak_fence_gate", open: false };
  const stations = [
    { x: 7, y: 64, z: 9, name: "chest" },
    { x: 9, y: 64, z: 9, name: "furnace" },
    { x: 10, y: 64, z: 9, name: "crafting_table" }
  ];
  let file;
  const world = await startWorld(t, {}, {
    async prepare(config, cwd) {
      const memory = await openMemory(config, cwd + "/data");
      file = memory.file;
      const area = memory.area("overworld");
      area.structures.push(hut);
      area.sectors = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [i, { x: i, y: 64, z: 0, at: Date.now() }]));
      for (const station of stations) rememberStation(area, station.name, station);
      memory.data.waypoints.home = { x: 8, y: 64, z: 8, dimension: "overworld" };
      await memory.save();
    }
  });
  const scene = scriptedWorld(world);
  for (const block of [...hut.blocks, hut.gate, ...stations]) scene.setBlock(block, block.name);
  for (const [name, count] of Object.entries({
    torch: 24, bread: 8, coal: 8, stone_pickaxe: 1, stone_axe: 1, stick: 8, oak_planks: 12
  })) scene.give(name, count);
  for (let x = 15; x < 23; x++) {
    for (let z = 6; z < 11; z++) {
      for (let y = 56; y < 64; y++) {
        const ore = x >= 18 && x <= 20 && y === 61 && z === 9;
        scene.setBlock({ x, y, z }, ore ? "iron_ore" : y === 63 ? "grass_block" : "stone");
      }
    }
  }
  await world.until(() => world.output.includes("Collect iron_ore mine_block=OK"), 40000);
  assert.ok(scene.inventory.some(item => item?.name === "raw_iron"));
  const mine = JSON.parse(await readFile(file, "utf8")).dimensions.overworld.mine;
  assert.ok(mine.route.length >= 2);
  assert.equal(mine.lights.length, 1);
  assert.equal(scene.blocks.get("17,63,8"), "torch");
  assert.doesNotMatch(world.output, /NO_PATH|CANNOT_DIG/);
});

test("flat terrain leaves an actual placement angle for the trail light", async t => {
  const { beaconAt } = await import("../../src/runtime/builds.js");
  const marker = beaconAt({ x: 10, y: 64, z: 8 }, 1);
  const world = await startWorld(t, {}, {
    async prepare(config, cwd) {
      const memory = await openMemory(config, cwd + "/data");
      const area = memory.area("overworld");
      area.structures.push(marker);
      memory.data.waypoints.home = { x: 8, y: 64, z: 8, dimension: "overworld" };
      await memory.save();
    }
  });
  const scene = scriptedWorld(world);
  scene.give("iron_pickaxe");
  scene.give("bread", 6);
  scene.give("torch", 24);
  scene.give("cobblestone");
  await world.until(() => scene.stats.placed === 2);
  assert.equal(scene.blocks.get("10,64,8"), "cobblestone");
  assert.equal(scene.blocks.get("10,65,8"), "torch");
  world.command("builds");
  await world.until(() => world.messages.some(m => m.includes("Trail light 1") && m.includes("2/2 complete")));
});

test("the client clears grass to place a table and crafts a tool", async t => {
  const world = await startWorld(t);
  const scene = scriptedWorld(world);
  scene.give("oak_planks", 3);
  scene.give("stick", 2);
  scene.give("crafting_table");
  for (let x = 6; x <= 10; x++) {
    for (let z = 6; z <= 10; z++) {
      if (x !== 8 || z !== 8) scene.setBlock({ x, y: 64, z }, "short_grass");
    }
  }
  await world.until(() => world.output.includes("gather_seeds=OK"));
  await world.until(() => world.output.includes("Craft wooden_pickaxe craft_item=OK"));
  assert.equal(scene.stats.digs, 1);
  assert.equal(scene.stats.placed, 1);
});

test("Alex collects a dropped sapling near a cut tree and replants it on the same soil", async t => {
  const world = await startWorld(t);
  const scene = scriptedWorld(world);
  const trunk = world.position.offset(6, 0, 0).floored();
  const drop = trunk.offset(2.5, 0.1, 0.5);
  scene.setBlock(trunk, "oak_log");
  scene.setBlock(trunk.offset(0, 1, 0), "oak_leaves");
  await world.until(() => scene.stats.digs === 1, 12000);
  scene.setBlock(trunk.offset(0, 1, 0), "air");
  world.item("oak_sapling", drop);
  await world.until(() => world.position.distanceTo(drop) < 1.2);
  scene.give("oak_sapling");
  world.client.write("entity_destroy", { entityIds: [98] });
  await world.until(() => world.output.includes("Replant oak_sapling place_block=OK"));
  assert.match(world.output, /Collect oak_sapling near the cut trunk collect_drop=OK/);
  assert.equal(scene.blocks.get("14,64,8"), "oak_sapling");
  world.command("garden");
  await world.until(() => world.messages.some(m => m.includes("oak_sapling") && m.includes("replanted=1")));
});
