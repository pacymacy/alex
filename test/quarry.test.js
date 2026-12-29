import test from "node:test";
import assert from "node:assert/strict";
import { Vec3 } from "vec3";
import { simulation } from "./support/simulation.js";
import { asVec } from "../src/minecraft/steps.js";
import { digRisk } from "../src/minecraft/mining.js";
import { rememberStation } from "../src/runtime/memory.js";

function field(depth) {
  const sim = simulation({ oak_planks: 24, wooden_pickaxe: 1, stick: 4, bread: 8, torch: 12 });
  const base = new Vec3(0, 64, 0);
  for (const [x, name] of [[-1, "chest"], [1, "crafting_table"]]) {
    const pos = base.offset(x, 0, 0);
    sim.put(pos, name);
    rememberStation(sim.state.area, name, pos);
  }
  sim.state.area.chests[0].checkedAt = Date.now();
  for (let x = 4; x < 30; x++) {
    for (let y = 62; y >= 64 - depth; y--) sim.put(new Vec3(x, y, 0), "dirt");
  }
  sim.step();
  return sim;
}

for (const depth of [1, 4, 6]) {
  test("a protected quarry works at soil depth " + depth + " and survives a supply trip", () => {
    const sim = field(depth);
    let interrupted = false;
    for (let n = 0; n < 100; n++) {
      sim.step();
      const { area } = sim.state;
      const q = area.quarry;
      if (!interrupted && q?.route.length >= 2 && q.next) {
        sim.state.area = JSON.parse(JSON.stringify(area));
        sim.bot.entity.position = new Vec3(0, 64, 0);
        interrupted = true;
      }
      if (area.stations.some(s => s.name === "furnace")) break;
    }
    const { area } = sim.state;
    const { quarry } = area;
    assert.ok(interrupted);
    assert.ok(sim.inventory.stone_pickaxe);
    assert.ok(area.stations.some(s => s.name === "furnace"));
    assert.equal(quarry.level, 64 - depth - 2);
    assert.ok(quarry.lights.length >= 1);
    let previous = asVec(quarry.entrance);
    for (const step of quarry.route) {
      const current = asVec(step);
      assert.equal(current.x - previous.x, 1);
      assert.ok([0, 1].includes(previous.y - current.y));
      const floor = current.offset(0, -1, 0);
      assert.equal(sim.bot.blockAt(floor).boundingBox, "block");
      assert.match(digRisk(sim.bot, floor, area), /staircase support/);
      assert.equal(sim.bot.blockAt(current.offset(0, 1, 0)).name, "air");
      previous = current;
    }
    assert.ok(sim.trace.filter(s => s.includes("Reach the stone quarry")).length >= 2);
  });
}

test("a quarry stops before lava and returns to base", () => {
  const sim = field(4);
  sim.put(new Vec3(8, 61, 1), "lava");
  for (let n = 0; n < 30 && sim.state.area.quarry?.status !== "blocked"; n++) sim.step();
  assert.equal(sim.state.area.quarry.status, "blocked");
  assert.equal(sim.state.area.quarry.route.length, 2);
  assert.equal(sim.bot.blockAt(new Vec3(8, 61, 0)).name, "dirt");
  assert.equal(sim.bot.entity.position.y, 64);
});
