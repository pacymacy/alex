// Fast state-transition fixture. Recipes use minecraft-data, not the planner's
// dependency table. Navigation, drops and furnace timing are idealized.
import assert from "node:assert/strict";
import minecraftData from "minecraft-data";
import { Vec3 } from "vec3";
import { buildAutonomyPlan } from "../../src/runtime/autonomy.js";
import { newDimension, rememberStation, point } from "../../src/runtime/memory.js";
import { recordResults } from "../../src/runtime/objectives.js";
import { SMELTS } from "../../src/minecraft/workshop.js";
import { asVec } from "../../src/minecraft/steps.js";
import { nearbyPlacement } from "../../src/minecraft/placement.js";
import { inventorySnapshot } from "../../src/minecraft/inventory.js";
import { logChanges } from "../../src/runtime/ledger.js";

const data = minecraftData("1.20.4");
const key = p => [p.x, p.y, p.z].join(",");
const drop = {
  stone: "cobblestone", deepslate: "cobbled_deepslate", coal_ore: "coal",
  iron_ore: "raw_iron", diamond_ore: "diamond", deepslate_diamond_ore: "diamond", grass_block: "dirt"
};

export function simulation(inventory = {}, persona = "default") {
  const blocks = new Map();
  const openGates = new Set();
  const equipped = {};
  const trace = [];
  const state = {
    autonomyEnabled: true, goalMode: "auto", tickCount: 0, waypoints: {},
    personality: { active: persona, policy: {} }, area: newDimension()
  };
  function put(position, name) {
    const pos = asVec(position);
    blocks.set(key(pos), { position: pos, name, type: data.blocksByName[name].id });
  }
  function blockAt(position) {
    const pos = position.floored();
    const name = blocks.get(key(pos))?.name ?? (pos.y === 63 ? "grass_block" : pos.y < 63 ? "stone" : "air");
    const { id, boundingBox } = data.blocksByName[name];
    return { position: pos, name, type: id, boundingBox, getProperties: () => ({ open: openGates.has(key(pos)) }) };
  }
  const bot = {
    registry: data, entity: { position: new Vec3(0, 64, 0) },
    entities: {}, game: { dimension: "overworld", minY: -64 }, time: { timeOfDay: 5000 },
    inventory: {
      items() {
        return Object.entries(inventory).filter(([, n]) => n > 0).flatMap(([name, count]) => {
          const info = data.itemsByName[name];
          assert.ok(info, "Unknown item " + name);
          return Array.from({ length: Math.ceil(count / info.stackSize) }, (_, i) => ({
            name, type: info.id, count: Math.min(count - i * info.stackSize, info.stackSize),
            maxDurability: info.maxDurability
          }));
        });
      },
      slots: equipped
    },
    getEquipmentDestSlot: slot => slot, health: 20, food: 20,
    blockAt, findBlocks({ matching, maxDistance, count }) {
      return [...blocks.values()].filter(b => [matching].flat().includes(b.type) &&
        b.position.distanceTo(bot.entity.position) <= maxDistance)
        .map(b => b.position).sort((a, b) => a.distanceTo(bot.entity.position) - b.distanceTo(bot.entity.position)).slice(0, count);
    },
    findBlock(opts) {
      const [pos] = bot.findBlocks({ ...opts, count: 1 });
      return pos ? blockAt(pos) : null;
    }
  };

  function gain(name, n = 1) {
    inventory[name] = (inventory[name] ?? 0) + n;
    assert.ok(inventory[name] >= 0, "Insufficient " + name);
    if (!inventory[name]) delete inventory[name];
  }

  function craft(action) {
    const recipes = data.recipes[data.itemsByName[action.item].id] ?? [];
    for (const recipe of recipes) {
      const times = Math.ceil(action.count / recipe.result.count);
      const cost = {};
      for (const id of (recipe.inShape?.flat() ?? recipe.ingredients).filter(value => value != null)) {
        const name = data.items[id].name;
        cost[name] = (cost[name] ?? 0) + times;
      }
      if (!Object.entries(cost).every(([name, count]) => inventory[name] >= count)) continue;
      if (recipe.inShape?.length > 2 || recipe.inShape?.[0].length > 2) {
        if (!state.area.stations.some(s => s.name === "crafting_table")) {
          gain("crafting_table", -1);
          const pos = nearbyPlacement(bot, "crafting_table");
          put(pos, "crafting_table");
          rememberStation(state.area, "crafting_table", pos);
        }
      }
      for (const [name, count] of Object.entries(cost)) gain(name, -count);
      gain(action.item, times * recipe.result.count);
      return;
    }
    assert.fail("Impossible recipe " + action.item + " with " + JSON.stringify(inventory));
  }

  function apply(action) {
    const { area } = state;
    switch (action.type) {
      case "set_waypoint":
        state.waypoints[action.name] = { ...point(bot.entity.position), dimension: bot.game.dimension };
        break;
      case "move_to":
      case "survey":
        bot.entity.position = asVec(action);
        break;
      case "goto_waypoint":
        bot.entity.position = asVec(state.waypoints[action.name]);
        break;
      case "mine_block": {
        const pos = asVec(action.position);
        assert.equal(blockAt(pos).name, action.block);
        put(pos, "air");
        gain(drop[action.block] ?? action.block);
        break;
      }
      case "gather_seeds":
        put(action.position, "air");
        break;
      case "place_block": {
        const pos = action.position ? asVec(action.position) : nearbyPlacement(bot, action.block);
        assert.equal(blockAt(pos).name, "air");
        gain(action.block, -1);
        put(pos, action.block);
        rememberStation(area, action.block, pos);
        break;
      }
      case "craft_item":
        craft(action);
        break;
      case "toggle_gate": {
        assert.equal(blockAt(asVec(action.position)).name, action.block);
        if (action.open) openGates.add(key(action.position));
        else openGates.delete(key(action.position));
        break;
      }
      case "inspect_chest":
      case "store_items":
      case "retrieve_items": {
        const chest = area.chests.find(c => key(c) === key(action.position));
        chest.checkedAt = Date.now();
        if (action.item) {
          const amount = action.type === "store_items" ? action.count : -action.count;
          gain(action.item, -amount);
          chest.items[action.item] = (chest.items[action.item] ?? 0) + amount;
          assert.ok(chest.items[action.item] >= 0);
        }
        break;
      }
      case "smelt": {
        const qty = Math.min(8, inventory[action.item]);
        gain("coal", -1);
        gain(action.item, -qty);
        gain(SMELTS[action.item], qty);
        break;
      }
      case "equip_gear":
        gain(action.item, -1);
        equipped[action.slot] = { name: action.item, count: 1, maxDurability: data.itemsByName[action.item].maxDurability };
        break;
      case "wait":
        break;
      default:
        assert.fail("Unexpected action " + action.type);
    }
  }

  function step() {
    state.tickCount++;
    const next = buildAutonomyPlan(bot, state);
    trace.push(next.summary);
    for (const action of next.actions) {
      const before = inventorySnapshot(bot);
      apply(action);
      logChanges(state.area, before, inventorySnapshot(bot), point(action.position ?? bot.entity.position),
        action, { reasonCode: "OK" });
    }
    recordResults(state.area, next, next.actions.map(() => ({ ok: true, reasonCode: "OK" })));
    return next;
  }

  function seed() {
    for (let x = -10; x < 10; x++) {
      for (const [z, name] of [[-8, "oak_log"], [8, "coal_ore"], [9, "iron_ore"], [10, "iron_ore"]]) {
        put(new Vec3(x, 64, z), name);
      }
      for (let z = -7; z <= 7; z++) {
        if (Math.abs(x) >= 8) put(new Vec3(x, 64, z), "stone");
      }
    }
    put(new Vec3(7, 64, 7), "hay_block");
    put(new Vec3(7, 64, 6), "hay_block");
    for (let i = 0; i < 3; i++) put(new Vec3(i, 64, -10), "diamond_ore");
  }
  return { bot, state, inventory, equipped, put, trace, step, seed };
}
