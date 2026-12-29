import test from "node:test";
import assert from "node:assert/strict";
import { simulation } from "./support/simulation.js";
import { inventorySnapshot } from "../src/minecraft/inventory.js";
import { supplyReport, missingGoals } from "../src/runtime/targets.js";
import { buildAutonomyPlan } from "../src/runtime/autonomy.js";
import { rememberStation, validateMemory } from "../src/runtime/memory.js";

test("pack goals distinguish carried items from available chest supplies and reopen after loss", () => {
  const { bot, state, inventory } = simulation({ bread: 2, torch: 18, iron_ingot: 4, coal: 1, charcoal: 3 });
  const report = () => supplyReport(bot, state, inventorySnapshot(bot));
  const chest = { x: 2, y: 64, z: 2, name: "chest", items: { bread: 3, torch: 8, stone_pickaxe: 1 } };
  state.area.chests.push(chest);
  assert.equal(report().pack[0].base, 0);
  chest.checkedAt = Date.now();
  const first = report();
  assert.deepEqual(first.pack[0], { label: "Food", have: 2, need: 6, base: 3 });
  assert.equal(first.pack[3].have, 4);
  assert.ok(first.kit.every(row => row.have >= row.need));
  assert.ok(missingGoals(first).includes("Food 2/6 (3 stored)"));
  assert.ok(!missingGoals(first).some(line => line.startsWith("Torches")));
  inventory.torch = 1;
  assert.ok(missingGoals(report()).includes("Torches 1/12 (8 stored)"));
  chest.merged = true;
  assert.ok(report().kit.every(row => !row.have));
  chest.merged = false;
  state.area.blocked.push({ ...chest, until: Date.now() + 30000 });
  assert.ok(report().kit.every(row => !row.have));
});

test("custom Cave Dweller thresholds guide both the actual decision and the progress report", () => {
  const { bot, state, step, put } = simulation({ bread: 8, stone_pickaxe: 1,
    torch: 12, charcoal: 8, stick: 2 }, "cave_dweller");
  state.personality.policy = { minFoodReserve: 4, minTorchReserve: 36, minCoalReserve: 5, minIronReserve: 9 };
  bot.entity.position.y = 56;
  step();
  for (const [x, name] of [[1, "chest"], [-1, "furnace"]]) {
    const station = bot.entity.position.offset(x, 0, 0);
    put(station, name);
    rememberStation(state.area, name, station);
  }
  state.area.chests[0].checkedAt = Date.now();
  const next = buildAutonomyPlan(bot, state);
  const report = supplyReport(bot, state, inventorySnapshot(bot));
  assert.deepEqual(report.pack.map(r => r.need), [4, 36, 9, 5]);
  assert.ok(missingGoals(report).includes("Torches 12/36"));
  assert.ok(report.home.some(r => r.label === "Mapped branches"));
  assert.equal(next.objective, "lights");
  assert.equal(next.actions[0].item, "torch");
  assert.equal(state.personality.stage, "CD-1");
  state.area.targets = report;
  const data = { version: 1, waypoints: state.waypoints, deaths: 0, dimensions: { overworld: state.area } };
  validateMemory(data);
  report.home[0].need = "invalid";
  assert.throws(() => validateMemory(data), /supply targets/);
});
