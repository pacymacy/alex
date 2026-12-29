// A late-game expedition, including the actual Mineflayer climb back to camp.
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import minecraftData from "minecraft-data";
import itemLoader from "prismarine-item";
import { openMemory, validateMemory } from "../src/runtime/memory.js";
import { startWorld } from "../test/support/server.js";
import { scriptedWorld } from "../test/support/protocol-world.js";
import { expeditionCamp, supplies, kit } from "../test/support/expedition.js";

let cleanup;
let file;
const blocks = [];
try {
  const world = await startWorld({ after: fn => { cleanup = fn; } }, {}, {
    radius: 2, daylight: true, soilDepth: 2, bottom: -55,
    async prepare(config, cwd) {
      const memory = await openMemory(config, cwd + "/data");
      file = memory.file;
      expeditionCamp(memory.area("overworld"), memory.data.waypoints,
        (pos, name) => blocks.push([pos, name]));
      await memory.save();
    }
  });
  world.child.stdout.pipe(process.stdout);
  world.child.stderr.pipe(process.stderr);
  const scene = scriptedWorld(world);
  for (const [pos, name] of blocks) scene.setBlock(pos, name);
  const data = minecraftData(world.version);
  const Item = itemLoader(world.version);
  const chest = Array(27).fill(null);
  Object.entries(kit).forEach(([name, count], i) => { chest[i] = new Item(data.itemsByName[name].id, count); });
  scene.containers.set("8,64,10", chest);
  for (const [name, count] of Object.entries(supplies)) scene.give(name, count);
  const load = async () => JSON.parse(await readFile(file, "utf8"));
  const started = Date.now();
  await world.until(async () => {
    const snapshot = await load();
    const mine = snapshot.dimensions.overworld.mine;
    assert.ok(!["blocked", "exhausted"].includes(mine?.status), "Expedition ended early at " + mine?.route.length);
    return snapshot.inventory?.snapshot.items.diamond_pickaxe && mine?.status === "finished";
  }, 1200000, 500);
  world.command("pause");
  await world.until(() => world.messages.some(m => m.includes("[alex] paused")));
  const snapshot = await load();
  validateMemory(snapshot);
  const area = snapshot.dimensions.overworld;
  const { mine } = area;
  assert.ok(area.milestones.deep_mine);
  assert.ok(mine.route.length >= 100 && mine.route.length <= 132);
  assert.ok(mine.lights.length >= 16);
  for (const step of mine.route) {
    assert.notEqual(scene.blockAt({ ...step, y: step.y - 1 }), "air");
  }
  for (const light of mine.lights) assert.equal(scene.blockAt(light), "torch");
  assert.ok(world.position.distanceTo(snapshot.waypoints.home) < 6);
  assert.equal(snapshot.deaths, 0);
  if (process.argv.includes("--snapshot")) {
    await mkdir("data", { recursive: true });
    await writeFile("data/soak-memory-diamond.json", JSON.stringify(snapshot, null, 2));
  }
  console.log(JSON.stringify({ seconds: Math.round((Date.now() - started) / 1000),
    steps: mine.route.length, y: mine.route.at(-1).y, lights: mine.lights.length,
    trips: mine.trips, stats: area.stats, packets: scene.stats }));
} finally {
  await cleanup?.();
}
