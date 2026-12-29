import test from "node:test";
import assert from "node:assert/strict";
import { logChanges, carriedItems, changeLines } from "../src/runtime/ledger.js";
import { newDimension, validateMemory } from "../src/runtime/memory.js";

const pos = { x: 15, y: 65, z: 8 };
const inv = (items, equipment = {}) => ({ items, equipment });
const ok = { reasonCode: "OK" };

test("moving an item into the off-hand changes equipment without inventing a loss", () => {
  const area = newDimension();
  const shield = { name: "shield", count: 1 };
  const before = inv({ shield: 1 }, { hand: shield });
  const after = inv({}, { "off-hand": shield });
  assert.deepEqual(carriedItems(before), { shield: 1 });
  assert.deepEqual(carriedItems(after), { shield: 1 });
  logChanges(area, before, after, pos, { type: "equip_gear" }, ok);
  assert.deepEqual(area.changes[0].items, {});
  assert.deepEqual(changeLines(area, "shield"), ["off-hand empty > shield @15,65,8"]);
  logChanges(area, after, inv({}, { "off-hand": { ...shield, uses: 59 } }), pos);
  assert.equal(area.changes.length, 1);
});

test("the ledger groups equal recipe deltas but separates transfers and failed actions", () => {
  const area = newDimension();
  const counts = n => inv({ oak_log: 3 - n, oak_planks: 4 * n });
  for (let i = 0; i < 3; i++) {
    logChanges(area, counts(i), counts(i + 1), pos, { type: "craft_item" }, ok, 1000 * (i + 1));
  }
  assert.equal(area.changes.length, 1);
  assert.deepEqual(area.changes[0].items, { oak_log: -3, oak_planks: 12 });
  const stash = inv({ oak_planks: 4 });
  logChanges(area, counts(3), stash, pos, { type: "store_items" }, ok, 4000);
  logChanges(area, stash, inv({ oak_planks: 2 }), pos, { type: "store_items" }, { reasonCode: "TIMEOUT" }, 5000);
  assert.deepEqual(changeLines(area, "plank"), [
    "store_items TIMEOUT -2 oak_planks @15,65,8",
    "store_items -8 oak_planks @15,65,8",
    "craft_item x3 +12 oak_planks @15,65,8"
  ]);
  assert.equal(changeLines(area, "oak_log").length, 1);
});

test("older saves need no log and new logs stay bounded and validated", () => {
  const area = newDimension();
  const data = { version: 1, deaths: 0, waypoints: {}, dimensions: { overworld: area } };
  validateMemory(data);
  logChanges(area, undefined, inv({ dirt: 2 }), pos);
  assert.equal(area.changes, undefined);
  for (let i = 0; i < 150; i++) {
    logChanges(area, inv({ dirt: i }), inv({ dirt: i + 1 }), pos, undefined, undefined, i * 1000);
  }
  assert.equal(area.changes.length, 80);
  assert.equal(area.changes[0].type, "inventory");
  assert.equal(area.changes.at(-1).at, 70000);
  validateMemory(JSON.parse(JSON.stringify(data)));
  area.changes[0].items.dirt = "many";
  assert.throws(() => validateMemory(data), /inventory change/);
});
