import test from "node:test";
import assert from "node:assert/strict";
import { startWorld } from "../support/server.js";
import { scriptedWorld } from "../support/protocol-world.js";

for (const version of ["1.21.4", "1.21.8"]) {
  test("equips, crafts and reports supplies on Minecraft Java " + version, async t => {
    const world = await startWorld(t, {}, { version });
    const scene = scriptedWorld(world);
    scene.give("iron_helmet");
    scene.give("spruce_log", 8);
    await world.until(() => world.output.includes("equip_gear=OK"));
    await world.until(() => world.output.includes("inspect_chest=OK"), 30000);
    world.command("pause");
    world.command("gear");
    await world.until(() => world.messages.some(m => m.includes("head=iron_helmet")));
    assert.ok(scene.inventory.some(i => i?.name === "wooden_pickaxe"));
    assert.doesNotMatch(world.output, /UNKNOWN_ERROR|NO_RECIPE|TIMEOUT/);
  });
}
