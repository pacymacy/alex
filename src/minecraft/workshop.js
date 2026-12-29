import { markMerged, samePoint } from "../runtime/memory.js";
import { asVec, failure, goals } from "./steps.js";
import { freeSlots, itemCounts } from "./inventory.js";
import { placeBlock } from "./placement.js";

export async function craftItem(bot, action, area, steps) {
  const name = action.item;
  const item = bot.registry.itemsByName[name];
  if (!item) throw failure("UNKNOWN_ITEM", "Unknown item: " + name);
  const count = Math.min(64, Math.max(1, Math.ceil(action.count ?? 1)));
  // Ask Mineflayer about the full batch before moving or placing a table.
  let recipe = bot.recipesFor(item.id, null, count, null)[0];
  let table = null;
  if (!recipe) {
    recipe = bot.recipesFor(item.id, null, count, true)[0];
    if (!recipe) throw failure("NO_RECIPE", "Missing materials for " + name);
    if (action.table) table = await approachStation(bot, area, "crafting_table", action.table, steps);
    else table = bot.findBlock({ matching: bot.registry.blocksByName.crafting_table.id, maxDistance: 8 });
    if (!table) table = await placeBlock(bot, { block: "crafting_table" }, area, steps);
    await steps.approach(table);
  }
  const times = Math.ceil(count / recipe.result.count);
  const before = itemCounts(bot.inventory.items())[name] ?? 0;
  await steps.do(() => bot.craft(recipe, times, table));
  if (!await steps.until(() => (itemCounts(bot.inventory.items())[name] ?? 0) >= before + count)) {
    throw failure("NO_DROP", "Craft did not produce requested quantity: " + name);
  }
}

async function approachStation(bot, area, name, position, steps) {
  const records = name === "chest" ? area.chests : area.stations;
  const record = records.find(entry => entry.name === name && samePoint(entry, position));
  if (!record) throw failure("BLOCK_NOT_FOUND", "Not an Alex station");
  const pos = asVec(record);
  if (!bot.blockAt(pos)) await steps.move(new goals.GoalNear(pos.x, pos.y, pos.z, 3));
  const block = bot.blockAt(pos);
  if (block?.name !== name) {
    if (block) records.splice(records.indexOf(record), 1);
    throw failure("BLOCK_NOT_FOUND", "Station missing: " + name);
  }
  await steps.approach(block);
  return block;
}

function updateChest(record, window) {
  const stacks = window.containerItems();
  record.items = itemCounts(stacks);
  record.checkedAt = Date.now();
  record.free = window.inventoryStart - stacks.length;
  record.space = {};
  for (const item of stacks) {
    if (item.nbt || item.components?.length || !(item.count < item.stackSize)) continue;
    record.space[item.name] = (record.space[item.name] ?? 0) + item.stackSize - item.count;
  }
}

export async function useChest(bot, action, area, steps) {
  const block = await approachStation(bot, area, "chest", action.position, steps);
  const record = area.chests.find(chest => samePoint(chest, block.position));
  if (record.merged || ["left", "right"].includes(block.getProperties?.().type)) {
    markMerged(record);
    throw failure("DANGER_ABORT", "Expected a single chest");
  }
  const chest = await steps.do(() => bot.openContainer(block));
  try {
    // Don't touch adjacent player storage joined to a chest after placement.
    if (chest.inventoryStart !== 27) {
      markMerged(record);
      throw failure("DANGER_ABORT", "Expected a single chest");
    }
    updateChest(record, chest);
    if (action.type === "inspect_chest") return;
    const deposit = action.type === "store_items";
    const source = deposit ? bot.inventory.items() : chest.containerItems();
    const item = source.find(entry => entry.name === action.item);
    if (!item) throw failure("UNKNOWN_ITEM", "No " + action.item + " in source");
    const room = deposit && !record.free
      ? (item.nbt || item.components?.length ? 0 : record.space[item.name] ?? 0) : Infinity;
    if (!room) throw failure("INVENTORY_FULL", "No room in chest");
    const count = Math.min(item.count, action.count, room);
    if (!Number.isInteger(count) || count <= 0) throw failure("INVALID_INPUT", "Invalid transfer count");
    const before = record.items[item.name] ?? 0;
    const method = deposit ? "deposit" : "withdraw";
    await steps.do(() => chest[method](item.type, item.metadata, count, item.nbt));
    updateChest(record, chest);
    if ((record.items[item.name] ?? 0) !== before + (deposit ? count : -count)) {
      throw failure("TRANSFER_FAILED", "Chest count did not change as expected");
    }
  } finally {
    if (bot.currentWindow === chest) {
      if (chest.inventoryStart === 27) updateChest(record, chest);
      chest.close();
    }
  }
}

export const SMELTS = {
  raw_iron: "iron_ingot", iron_ore: "iron_ingot", deepslate_iron_ore: "iron_ingot",
  potato: "baked_potato", chicken: "cooked_chicken", porkchop: "cooked_porkchop",
  beef: "cooked_beef", mutton: "cooked_mutton", cod: "cooked_cod", salmon: "cooked_salmon"
};

// Check the furnace on later ticks. Never hold the action loop for a 10–80 s batch.
export async function useFurnace(bot, action, area, steps) {
  const block = await approachStation(bot, area, "furnace", action.position, steps);
  const station = area.stations.find(s => samePoint(s, block.position));
  const window = await steps.do(() => bot.openFurnace(block));
  const output = window.outputItem();
  let collected = null;
  try {
    if (output) {
      if (!freeSlots(bot)) throw failure("INVENTORY_FULL", "Need room for furnace output");
      collected = { name: output.name, before: itemCounts(bot.inventory.items())[output.name] ?? 0 };
      await steps.do(() => window.takeOutput());
    }
    const items = bot.inventory.items();
    const input = items.find(i => i.name === action.item);
    const charcoal = (input ?? window.inputItem())?.name.endsWith("_log");
    const fuel = items.find(i => ["coal", "charcoal"].includes(i.name)) ??
      (charcoal ? items.find(i => i.name.endsWith("_planks") && !/^(crimson|warped)_/.test(i.name)) : null);
    const woodFuel = fuel?.name.endsWith("_planks");
    const capacity = woodFuel ? Math.floor(fuel.count * 1.5) : 8;
    if (!window.inputItem() && input && (SMELTS[input.name] || charcoal) && (window.fuelItem() || fuel || window.fuel > 0)) {
      await steps.do(() => window.putInput(input.type, input.metadata, Math.min(8, input.count, capacity)));
    }
    if (window.inputItem() && !window.fuelItem() && !window.fuel && fuel) {
      const amount = woodFuel ? Math.min(fuel.count, Math.ceil(window.inputItem().count / 1.5)) : 1;
      await steps.do(() => window.putFuel(fuel.type, fuel.metadata, amount));
    }
    if (action.item && !output && !window.inputItem()) {
      throw failure("NO_RECIPE", "Missing furnace input or fuel");
    }
  } finally {
    if (bot.currentWindow === window) {
      const remaining = window.inputItem()?.count ?? 0;
      station.batch = remaining ? {
        item: window.inputItem().name, count: remaining,
        needsFuel: !window.fuel && !window.fuelItem(),
        checkAt: Date.now() + Math.min(remaining, 3) * 10500
      } : null;
      window.close();
    }
  }
  if (collected && (itemCounts(bot.inventory.items())[collected.name] ?? 0) <= collected.before) {
    throw failure("TRANSFER_FAILED", "Furnace output missing");
  }
}
