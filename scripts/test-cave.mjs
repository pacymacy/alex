// End-to-end underground building and branch navigation against solid rock.
import assert from "node:assert/strict";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { validateMemory } from "../src/runtime/memory.js";
import { startWorld } from "../test/support/server.js";
import { scriptedWorld } from "../test/support/protocol-world.js";

let cleanup;
try {
  const world = await startWorld({ after: fn => { cleanup = fn; } }, {
    autonomy: { personality: { active: "cave_dweller" } },
    personalities: { cave_dweller: { undergroundBaseDepthTarget: 59 } }
  }, { radius: 2, daylight: true, soilDepth: 2 });
  world.child.stdout.pipe(process.stdout);
  world.child.stderr.pipe(process.stderr);
  const scene = scriptedWorld(world);
  for (const [name, count] of Object.entries({
    iron_pickaxe: 1, oak_planks: 24, stick: 8, coal: 20, torch: 48, bread: 16, iron_ingot: 15
  })) scene.give(name, count);
  const dir = world.cwd + "/data/worlds/";
  const [file] = await readdir(dir);
  const load = async () => JSON.parse(await readFile(dir + file, "utf8"));
  const started = Date.now();
  await world.until(async () => {
    const { dimensions, waypoints } = await load();
    const area = dimensions.overworld;
    return waypoints.mine_branch_alpha && waypoints.mine_branch_beta &&
      area.chests.some(chest => chest.y === 59) &&
      ["crafting_table", "furnace"].every(name => area.stations.some(s => s.name === name && s.y === 59));
  }, 300000, 500);
  world.command("pause");
  await world.until(() => world.messages.some(m => m.includes("[alex] paused")));
  const snapshot = await load();
  validateMemory(snapshot);
  const { dimensions, waypoints } = snapshot;
  assert.equal(waypoints.home_core.y, 59);
  const area = dimensions.overworld;
  for (const p of [...area.stations, ...area.chests]) assert.equal(scene.blockAt(p), p.name);
  for (const name of ["mine_branch_alpha", "mine_branch_beta", "surface_entry_main"]) {
    const count = world.messages.length;
    world.command("wp goto " + name);
    await world.until(() => world.messages.slice(count).some(m => m.includes("moved to waypoint: " + name)), 25000);
    assert.ok(world.position.distanceTo(waypoints[name]) <= 3);
  }
  assert.ok(world.position.y >= 63);
  if (process.argv.includes("--snapshot")) {
    await mkdir("data", { recursive: true });
    await writeFile("data/soak-memory-cave.json", JSON.stringify(snapshot, null, 2));
  }
  console.log(JSON.stringify({ seconds: Math.round((Date.now() - started) / 1000), waypoints,
    stations: area.stations.map(s => s.name), chests: area.chests.length, stats: area.stats }));
} finally {
  await cleanup?.();
}
