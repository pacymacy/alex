import assert from "node:assert/strict";
import test from "node:test";
import { Vec3 } from "vec3";
import { validateMemory } from "../src/runtime/memory.js";
import { simulation } from "./support/simulation.js";
import { expeditionCamp, supplies, kit } from "./support/expedition.js";

function camp(vein = true) {
  const sim = simulation({ ...supplies });
  sim.bot.entity.position = new Vec3(8, 64, 8);
  sim.state.deepMining = true;
  expeditionCamp(sim.state.area, sim.state.waypoints, sim.put, vein);
  return sim;
}

function runUntil(sim, condition, maxSteps = 650) {
  for (let i = 0; i < maxSteps; i++) {
    sim.step();
    if (i % 25 === 0) {
      const copy = JSON.parse(JSON.stringify({
        version: 1, deaths: 0, waypoints: sim.state.waypoints, dimensions: { overworld: sim.state.area }
      }));
      validateMemory(copy);
      sim.state.area = copy.dimensions.overworld;
    }
    if (condition()) return;
  }
  assert.fail("Did not reach objective. Last steps " + sim.trace.slice(-5).join(", "));
}

test("a prepared camp searches for buried diamonds, returns by the lit stairs and crafts at home", () => {
  const sim = camp();
  runUntil(sim, () => sim.inventory.diamond_pickaxe);
  const { mine, chests, milestones } = sim.state.area;
  assert.equal(mine.status, "finished");
  assert.equal(mine.trips, 1);
  assert.ok(mine.route.at(-1).y <= -38);
  assert.ok(milestones.deep_mine);
  assert.ok(mine.lights.length >= 16);
  assert.ok(sim.trace.filter(s => s === "Climb the marked stairs").length >= 7);
  assert.equal(sim.bot.entity.position.distanceTo(sim.state.waypoints.home), 0);
  for (const [item, count] of Object.entries(kit)) assert.equal(chests[0].items[item], count);
  assert.ok(chests[0].items.cobblestone > 200);
});

test("an empty mine has a finite depth, a short search gallery and a stopping point", () => {
  const sim = camp(false);
  runUntil(sim, () => sim.state.area.mine?.status === "exhausted");
  const { mine } = sim.state.area;
  assert.equal(mine.route.length, 132);
  assert.equal(mine.route.at(-1).y, -52);
  assert.equal(mine.lights.length, 22);
  assert.equal(sim.bot.entity.position.y, 64);
  assert.ok(!sim.state.area.milestones.deep_mine);
  for (let i = 0; i < 10; i++) sim.step();
  assert.equal(mine.status, "exhausted");
  assert.equal(mine.trips, 1);
});

test("interrupting a deep dig returns the miner with the route intact for a later trip", () => {
  const sim = camp();
  runUntil(sim, () => sim.state.area.mine?.route.length >= 37);
  sim.inventory.bread = 2;
  runUntil(sim, () => sim.state.area.mine.status === "preparing", 10);
  const { mine } = sim.state.area;
  assert.equal(mine.reason, "resupply");
  assert.equal(sim.bot.entity.position.y, 64);
  const stairs = structuredClone(mine.route);
  sim.inventory.bread = 10;
  mine.retryAt = 0;
  runUntil(sim, () => sim.inventory.diamond_pickaxe);
  assert.equal(sim.state.area.mine.trips, 2);
  assert.deepEqual(sim.state.area.mine.route.slice(0, stairs.length), stairs);
});

test("a liquid next to the first cut ends the expedition without disturbing the wall", () => {
  const sim = camp();
  sim.put(new Vec3(19, 61, 9), "lava");
  runUntil(sim, () => sim.state.area.mine?.status === "blocked", 35);
  assert.equal(sim.state.area.mine.route.length, 2);
  assert.equal(sim.bot.blockAt(new Vec3(19, 61, 8)).name, "stone");
  assert.equal(sim.bot.entity.position.y, 64);
});

test("a failed long climb shortens the next leg to a safe landing", () => {
  const sim = camp();
  runUntil(sim, () => sim.state.area.mine?.route.length >= 30);
  const { mine, blocked } = sim.state.area;
  const start = mine.route.length;
  blocked.push({ ...mine.route[start - 15], until: Date.now() + 90000 });
  sim.state.deepMining = false;
  const next = sim.step();
  assert.equal(next.summary, "Climb the marked stairs");
  assert.equal(sim.bot.entity.position.y, mine.entrance.y - start + 13);
  runUntil(sim, () => sim.state.area.mine.status === "preparing", 6);
  assert.equal(sim.bot.entity.position.y, 64);
});

test("an old milestone cannot substitute for the supplies actually left in the chest", () => {
  const sim = camp();
  sim.state.area.milestones.kit = { label: "Prepare a recovery kit", at: Date.now() - 600000 };
  sim.state.area.chests[0].items.bread = 0;
  sim.inventory.bread = 8;
  for (let i = 0; i < 10; i++) sim.step();
  assert.equal(sim.state.area.mine, undefined);
});

test("no deep trip with the setting off, insufficient protection, few surveys or low health", () => {
  for (const change of [
    sim => { sim.state.deepMining = false; },
    sim => { delete sim.inventory.iron_chestplate; sim.inventory.iron_ingot = 0; },
    sim => { sim.state.area.sectors = {}; },
    sim => { sim.bot.health = 14; }
  ]) {
    const sim = camp();
    change(sim);
    for (let i = 0; i < 12; i++) sim.step();
    assert.equal(sim.state.area.mine, undefined);
  }
});
