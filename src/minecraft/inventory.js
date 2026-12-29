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
  if (!item.name.endsWith("_" + suffix)) return Infinity;
  const tier = TIERS.indexOf(item.name.split("_")[0]);
  return tier < 0 ? Infinity : tier + 1;
}

// Do not displace special gear, an occupied off-hand or enchanted armor.
export function nextEquipmentUpgrade(bot) {
  if (!bot.getEquipmentDestSlot) return null;
  const items = bot.inventory.items();
  for (const [slot, suffix] of Object.entries(ARMOR)) {
    const current = worn(bot, slot);
    if (current?.enchants?.length) continue;
    let score = armorScore(current, suffix);
    let best;
    for (const item of items) {
      const value = armorScore(item, suffix);
      if (!Number.isFinite(value) || value <= score || remainingUses(item) === 0) continue;
      if (item.enchants?.some(e => e.name?.includes("binding"))) continue;
      best = item;
      score = value;
    }
    if (best) return { type: "equip_gear", item: best.name, slot, sourceSlot: best.slot };
  }
  if (!bot.supportFeature?.("doesntHaveOffHandSlot") && !worn(bot, "off-hand") &&
      items.some(item => item.name === "shield")) {
    return { type: "equip_gear", item: "shield", slot: "off-hand" };
  }
  return null;
}
