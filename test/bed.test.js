import test from "node:test";
import assert from "node:assert/strict";
import { Vec3 } from "vec3";
import { simulation } from "./support/simulation.js";
import { aloneInOverworld, safeBed, sheepWool } from "../src/minecraft/bed.js";
import { shelterAt } from "../src/runtime/builds.js";
import { bedtime } from "../src/runtime/bed.js";
import { digRisk } from "../src/minecraft/mining.js";

function cabin() {
  const { bot, put, state } = simulation();
  const shelter = shelterAt(bot.entity.position);
  for (const cell of shelter.blocks) {
    cell.name ??= "cobblestone";
    put(cell, cell.name);
  }
  shelter.status = "complete";
  shelter.gate = { x: 0, y: 64, z: 1, name: "oak_fence_gate", open: false };
  put(shelter.gate, shelter.gate.name);
  const bed = shelter.bed = { x: 0, y: 64, z: -1, name: "red_bed", head: { x: 1, y: 64, z: -1 }, nights: 0 };
  put(bed, bed.name);
  put(bed.head, bed.name);
  const blockAt = bot.blockAt;
  bot.blockAt = pos => {
    const cell = blockAt(pos);
    if (cell.name.endsWith("_bed")) cell.getProperties = () => ({
      part: pos.x ? "head" : "foot", facing: "east", occupied: false
    });
    return cell;
  };
  state.sleepWhenAlone = true;
  state.area.structures.push(shelter);
  bot.players = { Alex: {} };
  bot.username = "Alex";
  bot.time.timeOfDay = 18000;
  return { bot, shelter, put, state, area: state.area };
}

test("bed use requires a known solo roster, an intact own bed, a closed gate and the Overworld", () => {
  for (const change of [
    ({ bot }) => { bot.game.dimension = "the_nether"; },
    ({ bot }) => { bot.game.dimension = "the_end"; },
    ({ bot }) => { bot.game.dimension = "custom:overworld"; },
    ({ bot }) => { bot.game.bedWorks = false; },
    ({ bot }) => { bot.players = {}; },
    ({ bot }) => { bot.players.Owner = {}; },
    ({ bot }) => { bot.entities[12] = { id: 12, type: "player" }; },
    ({ bot }) => { bot.entities[12] = { name: "skeleton", position: new Vec3(10, 64, 0) }; },
    ({ bot }) => { bot.time.timeOfDay = 5000; },
    ({ bot }) => { bot.time.timeOfDay = 12100; },
    ({ bot }) => { bot.entity.position.z = 2; },
    ({ bot }) => { bot.isSleeping = true; },
    ({ shelter }) => { delete shelter.bed; },
    ({ shelter, put }) => put(shelter.blocks[0], "air"),
    ({ shelter, put }) => put(shelter.gate, "air"),
    ({ shelter, put }) => put({ ...shelter, y: 63 }, "air"),
    ({ shelter, put }) => put(shelter.bed.head, "air")
  ]) {
    const ctx = cabin();
    assert.equal(safeBed(ctx.bot, ctx.shelter), true);
    change(ctx);
    assert.equal(safeBed(ctx.bot, ctx.shelter), false, String(change));
    assert.equal(bedtime(ctx, ctx.shelter), null);
  }
});

test("bedtime is configurable, rate limited and protects both supports", () => {
  const ctx = cabin();
  ctx.state.sleepWhenAlone = false;
  assert.equal(bedtime(ctx, ctx.shelter), null);
  ctx.state.sleepWhenAlone = true;
  assert.equal(bedtime(ctx, ctx.shelter).actions[0].type, "sleep");
  assert.equal(bedtime(ctx, ctx.shelter), null);
  for (const x of [0, 1]) assert.equal(digRisk(ctx.bot, new Vec3(x, 63, -1), ctx.area), "Part of a build");
});

test("shearing reads wool color and skips named, young and already shorn animals", () => {
  const { bot } = cabin();
  assert.ok(aloneInOverworld(bot));
  const sheep = { name: "sheep", metadata: { 17: 14 } };
  assert.equal(sheepWool(bot, sheep), "red_wool");
  sheep.metadata[17] |= 16;
  assert.equal(sheepWool(bot, sheep), null);
  sheep.metadata = { 16: true };
  assert.equal(sheepWool(bot, sheep), null);
  sheep.metadata = { 2: "Friendly" };
  assert.equal(sheepWool(bot, sheep), null);
  sheep.metadata = {};
  assert.equal(sheepWool(bot, sheep), "white_wool");
  assert.equal(sheepWool(bot, { ...sheep, name: "wolf" }), null);
});
