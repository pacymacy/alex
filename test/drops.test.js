import test from "node:test";
import assert from "node:assert/strict";
import { Vec3 } from "vec3";
import { visibleDrops, findDrop, droppedItem, approachDrop } from "../src/minecraft/drops.js";

const pos = new Vec3(4, 64, 6);
const missing = () => { throw new TypeError("item metadata has not arrived"); };

test("incomplete drop metadata never throws or causes Alex to chase preexisting unknown items", () => {
  const prior = { name: "item", position: pos, getDroppedItem: missing };
  const bot = { entities: { 1: prior } };
  const previous = visibleDrops(bot);
  assert.equal(droppedItem(prior), null);
  assert.equal(findDrop(bot, pos, ["oak_log"], previous), undefined);
  const recent = { name: "item", position: pos.offset(1, 0, 0), getDroppedItem: missing };
  bot.entities[2] = recent;
  assert.equal(findDrop(bot, pos, ["oak_log"], previous), recent);
  const known = { name: "item", position: pos.offset(1, 0, 1), getDroppedItem: () => ({ name: "oak_log" }) };
  bot.entities[3] = known;
  assert.equal(findDrop(bot, pos, ["oak_log"], previous), known);
  known.isValid = false;
  recent.getDroppedItem = () => ({ name: "dirt" });
  assert.equal(findDrop(bot, pos, ["oak_log"], previous), undefined);
});

test("Alex will not follow a dropped item into lava or a missing chunk", async () => {
  for (const block of [{ name: "lava" }, { name: "magma_block" }, null]) {
    const bot = { blockAt: () => block };
    await approachDrop(bot, { position: pos }, { move: () => assert.fail("unsafe destination") });
  }
});

test("a pickup can finish before the path to the now-empty cell fails, but never overrides cancellation", async () => {
  const bot = { blockAt: () => ({ name: "air", boundingBox: "empty" }) };
  const error = Object.assign(new Error("no path"), { reasonCode: "NO_PATH" });
  const steps = { signal: { aborted: false }, move() { throw error; }, until: check => check() };
  await approachDrop(bot, { position: pos }, steps, () => true);
  await assert.rejects(approachDrop(bot, { position: pos }, steps, () => false), /no path/);
  steps.signal.aborted = true;
  await assert.rejects(approachDrop(bot, { position: pos }, steps, () => true), /no path/);
});
