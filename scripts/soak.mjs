import { readdir, readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { startWorld } from "../test/support/server.js";
import { scriptedWorld } from "../test/support/protocol-world.js";

const minutes = Number(process.argv[2] ?? 10);
const challenge = process.argv.includes("--challenge");
if (!Number.isFinite(minutes) || minutes <= 0 || minutes > 360) throw new Error("Specify up to 360 minutes");
let cleanup;
try {
  const world = await startWorld({ after: fn => { cleanup = fn; } }, {}, { radius: 3 });
  const scene = scriptedWorld(world);
  const started = Date.now();
  const end = started + minutes * 60000;
  const dir = world.cwd + "/data/worlds/";
  const [file] = await readdir(dir);
  const reasons = {};
  const actionsByType = {};
  let actions = 0;
  let lastAction = Date.now();
  world.child.stdout.on("data", chunk => {
    process.stdout.write(chunk);
    for (const [, type, reason] of chunk.toString().matchAll(/\b([a-z_]+)=([A-Z_]+)\b/g)) {
      lastAction = Date.now();
      actions++;
      actionsByType[type] = (actionsByType[type] ?? 0) + 1;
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

  const load = async () => JSON.parse(await readFile(dir + file, "utf8"));
  let breaks = 0;
  let repairs = 0;
  let missing;
  let night = false;
  let threats = 0;
  let resumes = 0;
  let nextEvent = started + 8 * 60000;
  let event = 0;
  async function disturb() {
    // Repeatedly exercise recovery after the initial progression, with known
    // environmental changes. No real players or models are contacted.
    const data = await load();
    const area = data.dimensions.overworld;
    switch (event++ % 6) {
      case 0: {
        const hut = area.structures.find(s => s.id === "shelter" && s.status === "complete");
        if (hut && !missing) {
          const { x, y, z, name } = hut.blocks[breaks % 13];
          missing = { key: [x, y, z].join(","), name };
          scene.setBlock({ x, y, z }, "air");
          breaks++;
        }
        break;
      }
      case 1:
        night = true;
        world.client.write("update_time", { age: 15000n, time: 15000n });
        break;
      case 2:
        night = false;
        world.client.write("update_time", { age: 25000n, time: 1000n });
        world.mob("zombie", world.position.offset(3, 0, 0), 101);
        threats++;
        break;
      case 3:
        world.client.write("entity_destroy", { entityIds: [101] });
        world.command("pause");
        await delay(1200);
        world.command("resume");
        resumes++;
        break;
      case 4:
        scene.give("dirt", 48);
        break;
      case 5:
        for (let x = 6; x <= 9; x++) scene.setBlock({ x, y: 64, z: 19 }, "hay_block");
        for (let x = 2; x <= 9; x++) scene.setBlock({ x, y: 64, z: -5 }, "stone");
        break;
    }
    console.log("[fixture] event", event);
  }

  async function report() {
    const data = await load();
    const area = data.dimensions.overworld;
    console.log(JSON.stringify({
      elapsed: Math.round((Date.now() - started) / 1000), actions, reasons, actionsByType, ...scene.stats,
      position: world.position.floored(), items: data.inventory?.snapshot.items,
      gear: data.inventory?.snapshot.equipment, goal: area?.current?.label,
      milestones: Object.keys(area?.milestones ?? {}), chests: area?.chests.length,
      builds: area?.structures.map(s => [s.label, s.confirmed, s.status]),
      sectors: Object.keys(area?.sectors ?? {}).length, breaks, repairs, threats, resumes, night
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
    if (challenge && Date.now() >= nextEvent) {
      await disturb();
      nextEvent += 90000;
    }
    if (missing && scene.blocks.get(missing.key) === missing.name) {
      repairs++;
      missing = null;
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
