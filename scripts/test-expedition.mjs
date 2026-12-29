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
const challenge = process.argv.includes("--challenge");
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
  let scene = scriptedWorld(world, { wearTools: challenge });
  for (const [pos, name] of blocks) scene.setBlock(pos, name);
  const data = minecraftData(world.version);
  const Item = itemLoader(world.version);
  const chest = Array(27).fill(null);
  Object.entries(kit).forEach(([name, count], i) => { chest[i] = new Item(data.itemsByName[name].id, count); });
  scene.containers.set("8,64,10", chest);
  for (const [name, count] of Object.entries(supplies)) scene.give(name, count);
  if (challenge) scene.give("hay_block", 2);
  const load = async () => JSON.parse(await readFile(file, "utf8"));
  const started = Date.now();
  let rejoined = false;
  let short = false;
  let meals = 0;
  await world.until(async () => {
    const snapshot = await load();
    const mine = snapshot.dimensions.overworld.mine;
    assert.ok(!["blocked", "exhausted"].includes(mine?.status), "Expedition ended early at " + mine?.route.length);
    if (challenge && mine?.status === "digging") {
      if (!rejoined && mine.route.length >= 24) {
        console.log("[fixture] Dropping the connection after step", mine.route.length);
        scene = await scene.rejoin();
        rejoined = true;
      } else if (!short && mine.route.length >= 48) {
        console.log("[fixture] Reducing the pack to two bread");
        const bread = scene.inventory.findIndex(i => i?.name === "bread");
        assert.ok(bread >= 0);
        scene.slot(bread, "bread", 2);
        short = true;
      } else if (meals < 2 && scene.stats.digs >= [28, 222][meals]) {
        world.health(20, 14);
        meals++;
      }
    }
    return snapshot.inventory?.snapshot.items.diamond_pickaxe && mine?.status === "finished";
  }, challenge ? 1500000 : 1200000, 500);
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
  if (challenge) {
    assert.ok(rejoined && short);
    assert.ok(mine.trips >= 2);
    assert.equal(scene.stats.snacks, 2);
    assert.ok(scene.inventory.some(i => i?.name === "iron_pickaxe" && i.durabilityUsed > 0));
    assert.ok(area.changes.some(change => change.items.diamond_pickaxe === 1));
  }
  if (process.argv.includes("--snapshot")) {
    await mkdir("data", { recursive: true });
    const name = challenge ? "diamond-challenge" : "diamond";
    await writeFile("data/soak-memory-" + name + ".json", JSON.stringify(snapshot, null, 2));
  }
  console.log(JSON.stringify({ seconds: Math.round((Date.now() - started) / 1000),
    steps: mine.route.length, y: mine.route.at(-1).y, lights: mine.lights.length,
    challenge, rejoined, trips: mine.trips, stats: area.stats, packets: scene.stats }));
} finally {
  await cleanup?.();
}
