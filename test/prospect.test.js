import test from "node:test";
import assert from "node:assert/strict";
import { Vec3 } from "vec3";
import { simulation } from "./support/simulation.js";
import { rememberStation } from "../src/runtime/memory.js";
import { shelterAt } from "../src/runtime/builds.js";
import { digRisk } from "../src/minecraft/mining.js";
import { asVec } from "../src/minecraft/steps.js";

function camp() {
  const sim = simulation({
    torch: 24, bread: 8, coal: 8, stone_pickaxe: 1, stone_axe: 1, stick: 8, oak_planks: 12
  });
  const { state, put } = sim;
  const { area } = state;
  state.waypoints.home = { x: 0, y: 64, z: 0, dimension: "overworld" };
  for (const [x, name] of [[-1, "chest"], [1, "furnace"], [2, "crafting_table"]]) {
    const pos = new Vec3(x, 64, 0);
    put(pos, name);
    rememberStation(area, name, pos);
  }
  area.chests[0].checkedAt = Date.now();
  area.sectors = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [i, { x: i, y: 64, z: 0, at: Date.now() }]));
  const hut = shelterAt(new Vec3(0, 64, -4));
  for (const block of hut.blocks) {
    block.name ??= "cobblestone";
    put(block, block.name);
  }
  hut.gate = { x: 0, y: 64, z: -3, name: "oak_fence_gate", open: false };
  put(hut.gate, hut.gate.name);
  area.structures.push(hut);
  sim.step();
  return sim;
}

test("a well supplied camp with no exposed iron excavates a bounded, lit staircase and returns", () => {
  const sim = camp();
  for (let n = 0; n < 220; n++) {
    sim.step();
    if (n % 11 === 0) sim.state.area = JSON.parse(JSON.stringify(sim.state.area));
    if (sim.state.area.mine?.status === "finished") break;
  }
  const { mine } = sim.state.area;
  assert.equal(mine.status, "finished");
  assert.equal(mine.route.length, 44);
  assert.equal(mine.route.at(-1).y, 20);
  assert.equal(mine.lights.length, 7);
  assert.equal(sim.bot.entity.position.distanceTo(sim.state.waypoints.home), 0);
  let prev = asVec(mine.entrance);
  for (const step of mine.route) {
    const current = asVec(step);
    assert.equal(prev.y - current.y, 1);
    assert.equal(prev.distanceTo(current), Math.SQRT2);
    const floor = current.offset(0, -1, 0);
    assert.equal(sim.bot.blockAt(floor).name, "stone");
    assert.match(digRisk(sim.bot, floor, sim.state.area), /staircase/);
    prev = current;
  }
});

test("finding a sealed iron vein changes the goal from digging to smelting and upgrades", () => {
  const sim = camp();
  for (let x = 10; x <= 12; x++) sim.put(new Vec3(x, 61, 1), "iron_ore");
  for (let i = 0; i < 50 && !sim.inventory.iron_pickaxe; i++) sim.step();
  assert.ok(sim.inventory.iron_pickaxe);
  assert.ok(sim.state.area.mine.route.length < 10);
  assert.ok(sim.trace.some(line => line.includes("Smelt")));
});

test("prospecting halts before lava, with no autonomous detour through the hazard", () => {
  const sim = camp();
  sim.put(new Vec3(11, 61, 1), "lava");
  for (let i = 0; i < 30 && sim.state.area.mine?.status !== "blocked"; i++) sim.step();
  const { mine } = sim.state.area;
  assert.equal(mine.status, "blocked");
  assert.equal(mine.route.length, 2);
  assert.equal(sim.bot.entity.position.y, 64);
  assert.equal(sim.bot.blockAt(new Vec3(11, 61, 0)).name, "stone");
});

test("no mining expedition with low provisions, at night or without a surface survey", () => {
  for (const change of [
    sim => { sim.inventory.bread = 1; },
    sim => { sim.bot.time.timeOfDay = 18000; },
    sim => { sim.state.area.sectors = {}; }
  ]) {
    const sim = camp();
    change(sim);
    sim.step();
    assert.equal(sim.state.area.mine, undefined);
  }
});
