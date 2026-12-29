import test from "node:test";
import assert from "node:assert/strict";
import { startWorld } from "../support/server.js";
import { scriptedWorld } from "../support/protocol-world.js";

test("Alex bakes three loaves and makes twelve torches in two decisions", async t => {
  const world = await startWorld(t, {}, { daylight: true });
  const scene = scriptedWorld(world);
  world.command("pause");
  await world.until(() => world.messages.some(m => m.includes("[alex] paused")));
  scene.give("crafting_table");
  scene.give("wheat", 9);
  scene.give("charcoal", 3);
  scene.give("stick", 3);
  world.command("stock torch 12");
  await world.until(() => world.messages.some(m => m.includes("torch target 12")));
  world.command("tick");
  await world.until(() => world.output.includes("set_waypoint=OK"));
  world.command("tick");
  await world.until(() => world.output.includes("Craft bread craft_item=OK"));
  assert.equal(scene.inventory.find(i => i?.name === "bread").count, 3);
  assert.equal(scene.stats.opens, 1);
  world.command("why");
  await world.until(() => world.messages.some(m => m.includes("Craft bread (OK)") && m.includes("1 step,")));
  world.command("tick");
  await world.until(() => world.output.includes("Craft torch craft_item=OK"));
  assert.equal(scene.inventory.find(i => i?.name === "torch").count, 12);
  assert.equal(scene.stats.crafts, 6);
  assert.equal(world.output.match(/craft_item=OK/g)?.length, 2);
});

test("grass and a pond lead to a tilled, replanted wheat plot and bread without a hay block", async t => {
  const world = await startWorld(t, {}, { daylight: true });
  const scene = scriptedWorld(world, { seedDrops: 1 });
  scene.give("wooden_pickaxe");
  scene.give("wooden_hoe");
  scene.give("bone");
  scene.give("crafting_table");
  scene.setBlock({ x: 15, y: 63, z: 8 }, "water");
  for (let x = 11; x <= 19; x++) {
    for (let z = 4; z <= 12; z++) {
      if (x !== 15 || z !== 8) scene.setBlock({ x, y: 64, z }, "short_grass");
    }
  }
  await world.until(() => world.output.includes("Craft bread craft_item=OK"), 40000);
  assert.ok(scene.inventory.some(i => i?.name === "bread"));
  assert.ok([...scene.blocks.values()].includes("farmland"));
  assert.ok([...scene.blocks.values()].includes("wheat"));
  assert.match(world.output, /gather_seeds=OK/);
  assert.match(world.output, /Craft bone_meal craft_item=OK/);
  assert.equal(world.output.match(/fertilize=OK/g)?.length, 3);
  assert.equal(world.output.match(/harvest=OK/g)?.length, 3);
  assert.equal(world.output.match(/plant=OK/g)?.length, 4);
  assert.doesNotMatch(world.output, /NO_PATH|NO_DROP|PLACEMENT_FAILED/);
});
