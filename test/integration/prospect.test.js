import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { startWorld } from "../support/server.js";
import { scriptedWorld } from "../support/protocol-world.js";
import { openMemory, rememberStation } from "../../src/runtime/memory.js";
import { shelterAt } from "../../src/runtime/builds.js";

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
