// Every candidate site has a dip. Build the house, then check a new hole
// under the roof gets repaired before the house is trusted again.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { openMemory, rememberStation, validateMemory } from "../src/runtime/memory.js";
import { startWorld } from "../test/support/server.js";
import { scriptedWorld } from "../test/support/protocol-world.js";

let cleanup;
let file;
const stations = [
  { x: 6, y: 64, z: 8, name: "crafting_table" },
  { x: 7, y: 64, z: 9, name: "furnace" },
  { x: 8, y: 64, z: 10, name: "chest" }
];
try {
  const world = await startWorld({ after: fn => { cleanup = fn; } }, {}, {
    radius: 2, daylight: true, soilDepth: 3,
    async prepare(config, cwd) {
      const memory = await openMemory(config, cwd + "/data");
      file = memory.file;
      const area = memory.area("overworld");
      for (const p of stations) rememberStation(area, p.name, p);
      memory.data.waypoints.home = { x: 8, y: 64, z: 8, dimension: "overworld" };
      await memory.save();
    }
  });
  world.child.stdout.pipe(process.stdout);
  world.child.stderr.pipe(process.stderr);
  const scene = scriptedWorld(world);
  for (const station of stations) scene.setBlock(station, station.name);
  for (let x = -3; x <= 20; x += 5) {
    for (let z = -2; z <= 20; z += 5) scene.setBlock({ x, y: 63, z }, "air");
  }
  for (const [name, count] of Object.entries({
    iron_pickaxe: 1, oak_planks: 24, stick: 8, torch: 24, bread: 8, cobblestone: 64
  })) scene.give(name, count);
  const load = async () => JSON.parse(await readFile(file, "utf8"));
  const hut = data => data.dimensions.overworld.structures.find(s => s.id === "shelter");
  const started = Date.now();
  await world.until(async () => hut(await load())?.gate?.open, 180000, 500);
  const before = hut(await load());
  assert.equal(before.confirmed, 48);
  const floor = { x: before.x, y: before.y - 1, z: before.z };
  assert.equal(scene.blockAt(floor), "grass_block");
  scene.setBlock(floor, "air");
  await world.until(async () => scene.blockAt(floor) === "cobblestone" && hut(await load()).confirmed === 49, 60000);
  const data = await load();
  validateMemory(data);
  const shelter = hut(data);
  assert.equal(shelter.status, "complete");
  assert.equal(shelter.blocks.filter(p => p.foundation).length, 2);
  for (const cell of shelter.blocks) assert.equal(scene.blockAt(cell), cell.name);
  console.log(JSON.stringify({ seconds: Math.round((Date.now() - started) / 1000),
    blocks: shelter.confirmed, stats: data.dimensions.overworld.stats }));
} finally {
  await cleanup?.();
}
