import test from "node:test";
import assert from "node:assert/strict";
import { startWorld } from "../support/server.js";
import { scriptedWorld } from "../support/protocol-world.js";

test("a well-fed injured bot waits for health before working again", async t => {
  const world = await startWorld(t);
  const scene = scriptedWorld(world);
  world.health(8);
  scene.give("oak_log", 3);
  await world.until(() => world.output.includes("Rest for natural healing"));
  assert.doesNotMatch(world.output, /craft_item=OK/);
  world.health(19);
  await world.until(() => world.output.includes("Craft oak_planks craft_item=OK"));
});

test("fire flags redirect Alex to a shallow pool with a solid floor", async t => {
  const world = await startWorld(t, {}, { soilDepth: 3 });
  const target = world.position.floored().offset(3, -1, 0);
  const flags = value => world.client.write("entity_metadata", {
    entityId: world.client.id, metadata: [{ key: 0, type: "byte", value }]
  });
  world.block(target, "water");
  flags(1);
  await world.until(() => Math.floor(world.position.x) === target.x, 7000);
  flags(0);
  await world.until(() => world.output.includes("cool_off=OK"));
  assert.equal(Math.floor(world.position.z), target.z);
});
