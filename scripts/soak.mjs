import { readdir, readFile, mkdir, writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { startWorld } from "../test/support/server.js";
import { scriptedWorld } from "../test/support/protocol-world.js";

const minutes = Number(process.argv[2] ?? 10);
const challenge = process.argv.includes("--challenge");
const snapshot = process.argv.includes("--snapshot");
const version = process.argv.find(arg => arg.startsWith("--version="))?.slice(10) ?? "1.20.4";
if (!["1.20.4", "1.21.4", "1.21.8"].includes(version)) throw new Error("Unsupported fixture version");
if (!Number.isFinite(minutes) || minutes <= 0 || minutes > 360) throw new Error("Specify up to 360 minutes");
let cleanup;
try {
  const world = await startWorld({ after: fn => { cleanup = fn; } }, {}, { radius: 3, version });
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
  let lostGear = 0;
  let requests = 0;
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
        world.client.write("update_time", { age: 15000n, time: 15000n, tickDayTime: true });
        break;
      case 2:
        night = false;
        world.client.write("update_time", { age: 25000n, time: 1000n, tickDayTime: true });
        world.mob("zombie", world.position.offset(3, 0, 0), 101);
        threats++;
        break;
      case 3:
        world.client.write("entity_destroy", { entityIds: [101] });
        world.command("pause");
        await delay(1200);
        if (event === 16) {
          // Remove just the tools, food and light supply from the pack.
          // This is a scripted loss, not an actual death or server respawn.
          for (let i = 9; i < 45; i++) {
            const name = scene.inventory[i]?.name;
            if (name?.endsWith("_pickaxe") || ["bread", "torch", "wheat", "hay_block"].includes(name)) {
              scene.slot(i, name, 0);
              lostGear++;
            }
          }
        }
        world.command("resume");
        resumes++;
        break;
      case 4:
        scene.give("dirt", 48);
        if (event === 11) {
          world.command("stock torch 24");
          requests++;
        }
        break;
      case 5:
        for (let x = 6; x <= 9; x++) scene.setBlock({ x, y: 64, z: 19 }, "hay_block");
        for (let x = 2; x <= 9; x++) scene.setBlock({ x, y: 64, z: -5 }, "stone");
        for (let x = 2; x <= 9; x++) {
          scene.setBlock({ x, y: 64, z: -6 }, "iron_ore");
          scene.setBlock({ x, y: 64, z: -7 }, "coal_ore");
          scene.setBlock({ x, y: 64, z: 20 }, "oak_log");
        }
        break;
    }
    console.log("[fixture] event", event);
  }

  async function report() {
    const data = await load();
    const area = data.dimensions.overworld;
    console.log(JSON.stringify({
      version, elapsed: Math.round((Date.now() - started) / 1000), actions, reasons, actionsByType, ...scene.stats,
      position: world.position.floored(), items: data.inventory?.snapshot.items,
      gear: data.inventory?.snapshot.equipment, goal: area?.current?.label,
      milestones: Object.keys(area?.milestones ?? {}), chests: area?.chests.length,
      builds: area?.structures.map(s => [s.label, s.confirmed, s.status]),
      sectors: Object.keys(area?.sectors ?? {}).length, breaks, repairs, threats, resumes, night,
      lostGear, requests, stock: area?.stock, stored: area?.chests.map(c => c.items),
      stats: area?.stats, deaths: data.deaths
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
    if (missing && scene.blocks.has(missing.key)) {
      const current = (await load()).dimensions.overworld.structures.find(s => s.id === "shelter");
      const restored = current?.blocks.find(p => [p.x, p.y, p.z].join(",") === missing.key);
      if (current?.status === "complete" && scene.blocks.get(missing.key) === restored?.name) {
        repairs++;
        missing = null;
      }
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
  if (snapshot) {
    await mkdir("data", { recursive: true });
    const path = version === "1.20.4" ? "data/soak-memory.json" : "data/soak-memory-" + version + ".json";
    await writeFile(path, JSON.stringify(await load(), null, 2) + "\n");
    console.log("Saved offline test memory to " + path);
  }
} finally {
  await cleanup?.();
}
