import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { startWorld } from "../support/server.js";
import { scriptedWorld } from "../support/protocol-world.js";
import { openMemory, rememberStation } from "../../src/runtime/memory.js";
import { shelterAt } from "../../src/runtime/builds.js";

test("Alex shears, crafts, installs both bed halves and only sleeps after the other player leaves", async t => {
  const hut = shelterAt({ x: 8, y: 64, z: 8 });
  for (const cell of hut.blocks) cell.name ??= "cobblestone";
  hut.gate = { x: 8, y: 64, z: 9, name: "oak_fence_gate", open: false };
  const stations = ["crafting_table", "furnace", "chest"].map((name, i) => ({ name, x: 6 + i, y: 64, z: 12 }));
  let file;
  const world = await startWorld(t, {}, {
    async prepare(config, cwd) {
      const memory = await openMemory(config, cwd + "/data");
      file = memory.file;
      const area = memory.area("overworld");
      area.structures.push(hut);
      for (const station of stations) rememberStation(area, station.name, station);
      memory.data.waypoints.home = { x: 8, y: 64, z: 11, dimension: "overworld" };
      await memory.save();
    }
  });
  const load = async () => JSON.parse(await readFile(file, "utf8")).dimensions.overworld;
  const { client } = world;
  const addPlayer = (name, uuid) => client.write("player_info", {
    action: { add_player: true, update_listed: true },
    data: [{ uuid, player: { name, properties: [] }, listed: 1 }]
  });
  const visitor = randomUUID();
  addPlayer("AlexTest", client.uuid);
  const scene = scriptedWorld(world);
  for (const block of [...hut.blocks, hut.gate, ...stations]) scene.setBlock(block, block.name);
  for (const [item, amount] of Object.entries({
    iron_pickaxe: 1, iron_ingot: 2, oak_planks: 3, bread: 8, torch: 16, coal: 5
  })) scene.give(item, amount);
  world.mob("sheep", world.position.offset(2, 0, 4), 111);
  let sheared = 0;
  let slept = 0;
  client.on("use_entity", ({ target, mouse }) => {
    if (target !== 111 || mouse !== 0 || scene.held?.name !== "shears") return;
    sheared++;
    client.write("entity_metadata", { entityId: 111, metadata: [{ key: 17, type: "byte", value: 16 }] });
    scene.give("white_wool", 3);
  });
  client.on("block_place", ({ location }) => {
    if (scene.blockAt(location) !== "white_bed") return;
    slept++;
    client.write("entity_metadata", { entityId: client.id, metadata: [{ key: 6, type: "pose", value: 2 }] });
  });
  await world.until(() => world.output.includes("fit_bed=OK"), 35000);
  assert.equal(sheared, 1);
  assert.equal(scene.blocks.get("8,64,7"), "white_bed");
  assert.equal(scene.blocks.get("9,64,7"), "white_bed");
  addPlayer("Visitor", visitor);
  client.write("update_time", { age: 15000n, time: 15000n });
  await world.until(() => scene.stats.gateToggles === 2);
  await delay(1600);
  assert.equal(slept, 0);
  client.write("player_remove", { players: [visitor] });
  await world.until(() => slept === 1);
  client.write("update_time", { age: 25000n, time: 1000n });
  client.write("animation", { entityId: client.id, animation: 2 });
  await world.until(() => world.output.includes("sleep=OK"));
  await world.until(async () => (await load()).structures[0].bed?.nights === 1);
  assert.ok((await load()).milestones.sleep);
  assert.doesNotMatch(world.output, /NO_PATH|CANNOT_DIG|PLACEMENT_FAILED/);
});
