import { readdir, readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { startWorld } from "../test/support/server.js";
import { scriptedWorld } from "../test/support/protocol-world.js";

const minutes = Number(process.argv[2] ?? 10);
if (!Number.isFinite(minutes) || minutes <= 0 || minutes > 360) throw new Error("Specify up to 360 minutes");
let cleanup;
try {
  const world = await startWorld({ after: fn => { cleanup = fn; } });
  const scene = scriptedWorld(world);
  const started = Date.now();
  const end = started + minutes * 60000;
  const dir = world.cwd + "/data/worlds/";
  const [file] = await readdir(dir);
  const reasons = {};
  let actions = 0;
  let lastAction = Date.now();
  world.child.stdout.on("data", chunk => {
    process.stdout.write(chunk);
    for (const [, reason] of chunk.toString().matchAll(/\b[a-z_]+=([A-Z_]+)\b/g)) {
      lastAction = Date.now();
      actions++;
      reasons[reason] = (reasons[reason] ?? 0) + 1;
    }
  });
  world.child.stderr.on("data", chunk => process.stderr.write(chunk));
  for (let x = -2; x <= 18; x++) {
    for (const [z, name] of [[15, "oak_log"], [0, "coal_ore"], [-1, "iron_ore"], [-2, "iron_ore"]]) {
      scene.setBlock({ x, y: 64, z }, name);
    }
    for (const z of [1, 2, 3]) scene.setBlock({ x, y: 64, z }, "stone");
  }
  for (let x = 1; x <= 3; x++) scene.setBlock({ x, y: 64, z: 8 }, "diamond_ore");
  for (let x = 9; x <= 11; x++) scene.setBlock({ x, y: 64, z: 10 }, "hay_block");

  async function report() {
    const data = JSON.parse(await readFile(dir + file, "utf8"));
    const area = data.dimensions.overworld;
    console.log(JSON.stringify({
      elapsed: Math.round((Date.now() - started) / 1000), actions, reasons, ...scene.stats,
      position: world.position.floored(), items: data.inventory?.snapshot.items,
      gear: data.inventory?.snapshot.equipment, goal: area?.current?.label,
      milestones: Object.keys(area?.milestones ?? {}), chests: area?.chests.length,
      builds: area?.structures.map(s => [s.label, s.confirmed, s.status])
    }));
  }
  let nextReport = started + 60000;
  let nextHunger = started + 150000;
  while (Date.now() < end) {
    await delay(1000);
    if (world.child.exitCode !== null || world.child.signalCode) throw new Error("Alex exited unexpectedly");
    if (Date.now() - lastAction > 100000) throw new Error("Action loop stalled");
    if (Date.now() >= nextHunger) {
      world.health(18, 14);
      nextHunger += 240000;
    }
    if (Date.now() >= nextReport) {
      await report();
      nextReport += 60000;
    }
  }
  await report();
  world.child.kill("SIGTERM");
  await world.until(() => world.child.exitCode !== null);
  if (world.child.exitCode !== 0 || !actions) throw new Error("Invalid session");
} finally {
  await cleanup?.();
}
