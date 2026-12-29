import { isFood } from "./survival.js";

const ARMOR = { head: "helmet", torso: "chestplate", legs: "leggings", feet: "boots" };
const TIERS = ["leather", "golden", "chainmail", "iron", "diamond", "netherite"];
const KEEP = {
  dirt: 16, cobblestone: 128, cobbled_deepslate: 128, deepslate: 64,
  andesite: 32, diorite: 32, granite: 32, gravel: 16, netherrack: 32,
  rotten_flesh: 8, spider_eye: 4, string: 32, bone: 32
};

export function disposable(item, counts) {
  return Object.hasOwn(KEEP, item.name) && counts[item.name] - item.count >= KEEP[item.name] &&
    !item.nbt && !item.components?.length;
}

export function itemCounts(items) {
  const counts = {};
  for (const { name, count } of items) {
    counts[name] = (counts[name] ?? 0) + count;
  }
  return counts;
}

export function remainingUses(item) {
  if (!item?.maxDurability) return null;
  return Math.max(0, item.maxDurability - (item.durabilityUsed ?? 0));
}

function describe(item) {
  if (!item) return null;
  const uses = remainingUses(item);
  return { name: item.name, count: item.count, ...(uses === null ? {} : { uses }) };
}

export function worn(bot, slot) {
  if (!bot.inventory.slots || !bot.getEquipmentDestSlot) return null;
  if (slot === "off-hand" && bot.supportFeature?.("doesntHaveOffHandSlot")) return null;
  return bot.inventory.slots[bot.getEquipmentDestSlot(slot)] ?? null;
}

export function freeSlots(bot) {
  return bot.inventory.emptySlotCount?.() ?? Math.max(0, 36 - bot.inventory.items().length);
}

export function inventorySnapshot(bot) {
  const items = bot.inventory.items();
  const equipment = { hand: describe(bot.heldItem) };
  for (const slot of [...Object.keys(ARMOR), "off-hand"]) equipment[slot] = describe(worn(bot, slot));
  return {
    items: itemCounts(items),
    tools: items.filter(item => item.maxDurability).map(describe),
    equipment,
    food: items.filter(item => isFood(bot, item.name)).reduce((total, item) => total + item.count, 0),
    free: freeSlots(bot)
  };
}

function armorScore(item, suffix) {
  if (!item) return 0;
  if (suffix === "shield") return item.name === "shield" ? 1 : Infinity;
  if (!item.name.endsWith("_" + suffix)) return Infinity;
  const tier = TIERS.indexOf(item.name.split("_")[0]);
  return tier < 0 ? Infinity : tier + 1;
}

function almostBroken(item) {
  const uses = remainingUses(item);
  return uses !== null && uses <= Math.ceil(item.maxDurability * 0.1);
}

export function needsProtection(bot, slot) {
  const current = worn(bot, slot);
  if (slot === "off-hand" && bot.supportFeature?.("doesntHaveOffHandSlot")) return false;
  if (!current) return true;
  if (current.enchants?.length) return false;
  if (slot === "off-hand") return current.name === "shield" && almostBroken(current);
  const tier = armorScore(current, ARMOR[slot]);
  const iron = TIERS.indexOf("iron") + 1;
  return tier < iron || (tier === iron && almostBroken(current));
}

// Keep special gear and enchanted items in place. Change to a duplicate
// only when the worn item is failing and the spare has useful life left.
export function nextEquipmentUpgrade(bot) {
  if (!bot.getEquipmentDestSlot) return null;
  const items = bot.inventory.items();
  for (const [slot, suffix] of [...Object.entries(ARMOR), ["off-hand", "shield"]]) {
    if (slot === "off-hand" && bot.supportFeature?.("doesntHaveOffHandSlot")) continue;
    const current = worn(bot, slot);
    if (current?.enchants?.length) continue;
    let score = armorScore(current, suffix);
    let best;
    for (const item of items) {
      const value = armorScore(item, suffix);
      if (!Number.isFinite(value) || value < score || remainingUses(item) === 0) continue;
      if (value === score && (best
        ? remainingUses(item) <= remainingUses(best)
        : !almostBroken(current) || almostBroken(item))) continue;
      if (current && !almostBroken(current) && almostBroken(item)) continue;
      if (item.enchants?.some(e => e.name?.includes("binding"))) continue;
      best = item;
      score = value;
    }
    if (best) return {
      type: "equip_gear", item: best.name, slot, sourceSlot: best.slot, uses: remainingUses(best)
    };
  }
  return null;
}
