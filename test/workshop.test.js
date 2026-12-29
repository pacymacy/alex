import test from "node:test";
import assert from "node:assert/strict";
import { Vec3 } from "vec3";
import { newDimension, rememberStation } from "../src/runtime/memory.js";
import { useChest, useFurnace, craftItem } from "../src/minecraft/workshop.js";
import { cooldown, recordResults } from "../src/runtime/objectives.js";
import { simulation } from "./support/simulation.js";
import { buildAutonomyPlan } from "../src/runtime/autonomy.js";

const steps = {
  do: op => op(),
  approach: async () => {},
  until: async check => check()
};
function workstation(name) {
  const pos = new Vec3(1, 64, 0);
  const area = newDimension();
  rememberStation(area, name, pos);
  const items = [];
  const window = {
    inventoryStart: 27,
    close() { bot.currentWindow = null; }
  };
  const bot = {
    inventory: { items: () => items }, currentWindow: window,
    blockAt: () => ({ name, position: pos }),
    openContainer: async () => window, openFurnace: async () => window
  };
  return { pos, area, items, bot, window };
}

test("untracked or merged chests cannot be used", async () => {
  const { pos, area, bot, window } = workstation("chest");
  const action = { type: "inspect_chest", position: pos };
  await assert.rejects(useChest(bot, action, newDimension(), steps), /Not an Alex station/);
  window.inventoryStart = 54;
  window.containerItems = () => [];
  await assert.rejects(useChest(bot, action, area, steps), /single chest/);
  assert.equal(bot.currentWindow, null);
  assert.equal(area.chests[0].checkedAt, null);
});

test("stored quantities round trip and stale chest contents are corrected", async () => {
  const { pos, area, items, bot, window } = workstation("chest");
  const carried = { name: "coal", type: 1, count: 40 };
  const stored = { name: "coal", type: 1, count: 10 };
  items.push(carried);
  window.containerItems = () => stored.count ? [stored] : [];
  window.deposit = async (_, __, n) => { carried.count -= n; stored.count += n; };
  window.withdraw = async (_, __, n) => { carried.count += n; stored.count -= n; };
  const params = { position: pos, item: "coal", count: 20 };
  await useChest(bot, { type: "store_items", ...params }, area, steps);
  assert.equal(area.chests[0].items.coal, 30);
  assert.equal(bot.currentWindow, null);
  bot.currentWindow = window;
  await useChest(bot, { type: "retrieve_items", ...params }, area, steps);
  assert.equal(carried.count, 40);
  assert.equal(area.chests[0].items.coal, 10);
  stored.count = 0;
  bot.currentWindow = window;
  await assert.rejects(useChest(bot, { type: "retrieve_items", ...params }, area, steps), /No coal/);
  assert.deepEqual(area.chests[0].items, {});
  assert.equal(bot.currentWindow, null);
});

test("furnaces run between decisions, collecting actual output before closing", async () => {
  const { pos, area, items, bot, window } = workstation("furnace");
  const ore = { name: "raw_iron", type: 2, count: 10 };
  const coal = { name: "coal", type: 1, count: 1 };
  items.push(ore, coal);
  let input;
  let fuel;
  let output;
  window.inputItem = () => input;
  window.fuelItem = () => fuel;
  window.outputItem = () => output;
  window.putInput = async (type, meta, count) => { input = { ...ore, count }; ore.count -= count; };
  window.putFuel = async (type, meta, count) => { fuel = { ...coal, count }; coal.count -= count; };
  window.takeOutput = async () => { items.push(output); output = null; };
  await useFurnace(bot, { position: pos, item: "raw_iron" }, area, steps);
  assert.equal(area.stations[0].batch.count, 8);
  assert.equal(ore.count, 2);
  assert.equal(coal.count, 0);
  assert.equal(bot.currentWindow, null);
  bot.currentWindow = window;
  input = fuel = null;
  output = { name: "iron_ingot", count: 8 };
  await useFurnace(bot, { position: pos }, area, steps);
  assert.equal(area.stations[0].batch, null);
  assert.equal(items.at(-1).count, 8);
  assert.equal(bot.currentWindow, null);
});

test("an impossible recipe never places a table or starts a partial batch", async () => {
  const bot = {
    registry: { itemsByName: { stick: { id: 2 } } },
    recipesFor(id, metadata, count) {
      assert.equal(count, 20);
      return [];
    }
  };
  await assert.rejects(craftItem(bot, { item: "stick", count: 20 }, newDimension(), steps), /Missing materials/);
});

test("failed recipes cool down and do not monopolize every tick", () => {
  const sim = simulation({ oak_planks: 10, stick: 2 });
  sim.step();
  const next = buildAutonomyPlan(sim.bot, sim.state);
  const result = [{ ok: false, reasonCode: "NO_RECIPE" }];
  recordResults(sim.state.area, next, result);
  assert.equal(cooldown(sim.state.area, next), undefined);
  recordResults(sim.state.area, next, result);
  assert.ok(cooldown(sim.state.area, next));
  assert.notDeepEqual(buildAutonomyPlan(sim.bot, sim.state).actions, next.actions);
  sim.state.area.retries[0].retryAfter = 0;
  assert.deepEqual(buildAutonomyPlan(sim.bot, sim.state).actions, next.actions);
});

test("planks can fuel charcoal when exposed coal is unavailable", async () => {
  const { pos, area, items, bot, window } = workstation("furnace");
  const logs = { name: "oak_log", type: 2, count: 8 };
  const planks = { name: "oak_planks", type: 1, count: 2 };
  items.push(logs, planks);
  let input;
  let fuel;
  window.inputItem = () => input;
  window.fuelItem = () => fuel;
  window.outputItem = () => null;
  window.putInput = async (type, meta, count) => { input = { ...logs, count }; };
  window.putFuel = async (type, meta, count) => { fuel = { ...planks, count }; };
  await useFurnace(bot, { position: pos, item: "oak_log" }, area, steps);
  assert.equal(input.count, 3);
  assert.equal(fuel.count, 2);
  assert.equal(area.stations[0].batch.item, "oak_log");
});
