// A supply-poor start with a real client and a scripted world. There is no
// surface stone, exposed ore, food or equipment. The server accelerates crop
// growth and furnace output and supplies seeds on the first two grass digs.
import { readdir, readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { Vec3 } from "vec3";
import { startWorld } from "../test/support/server.js";
import { scriptedWorld } from "../test/support/protocol-world.js";

const dry = process.argv.includes("--dry");
const soilDepth = Number(process.argv.slice(2).find(arg => arg !== "--dry") ?? 4);
if (!Number.isInteger(soilDepth) || soilDepth < 1 || soilDepth > 6) throw new Error("Choose 1 to 6 soil layers");
let cleanup;
let crops;
try {
  const world = await startWorld({ after: fn => { cleanup = fn; } }, {}, {
    radius: 2, daylight: true, soilDepth
  });
  world.child.stdout.pipe(process.stdout);
  world.child.stderr.pipe(process.stderr);
  const scene = scriptedWorld(world, { seedDrops: 2 });
  for (const [x, z] of [[4, 12], [8, 15], [12, 14], [-1, 12], [16, 15], [15, 2], [6, 0], [1, 2]]) {
    for (let height = 0; height < 4; height++) scene.setBlock(new Vec3(x, 64 + height, z), "oak_log");
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) scene.setBlock(new Vec3(x + dx, 68, z + dz), "oak_leaves");
    }
  }
  if (!dry) scene.setBlock(new Vec3(1, 63, 8), "water");
  for (let z = 4; z <= 11; z++) scene.setBlock(new Vec3(3, 64, z), "short_grass");
  crops = setInterval(() => {
    for (const [key, block] of scene.blocks) {
      if (block === "wheat") scene.setBlock(new Vec3(...key.split(",").map(Number)), "wheat", 7);
    }
  }, 90000);
  const directory = world.cwd + "/data/worlds/";
  const [file] = await readdir(directory);
  const load = async () => JSON.parse(await readFile(directory + file, "utf8"));
  const started = Date.now();
  await world.until(async () => {
    const data = await load();
    const area = data.dimensions.overworld;
    const items = data.inventory?.snapshot.items;
    return items?.stone_pickaxe && items.bread && items.torch && area.chests.length &&
      area.stations.some(s => s.name === "furnace") && area.garden.some(p => p.harvests);
  }, 480000, 500);
  const data = await load();
  const { milestones, stats, quarry } = data.dimensions.overworld;
  assert.ok(data.dimensions.overworld.garden.some(p => Boolean(p.dry) === dry && p.harvests));
  assert.ok(quarry?.route.length, "Alex did not open a quarry");
  assert.ok(scene.stats.smelts > 0, "No logs converted to charcoal");
  for (const { x, y, z } of quarry.route) {
    assert.ok(["stone", "grass_block", "dirt"].includes(scene.blockAt({ x, y: y - 1, z })), "Broken step");
    assert.equal(scene.blockAt({ x, y: y + 1, z }), "air", "Blocked headroom");
  }
  console.log(JSON.stringify({ seconds: Math.round((Date.now() - started) / 1000), soilDepth, dry,
    items: data.inventory.snapshot.items, milestones: Object.keys(milestones), steps: quarry.route.length, stats }));
} finally {
  clearInterval(crops);
  await cleanup?.();
}
