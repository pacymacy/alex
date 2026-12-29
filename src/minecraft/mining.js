import { failure, asVec } from "./steps.js";
import { visibleDrops, findDrop, approachDrop } from "./drops.js";
import { freeSlots, itemCounts, remainingUses } from "./inventory.js";
import { findNearbyHostiles } from "./survival.js";
import { samePoint } from "../runtime/memory.js";
import { floorOf } from "./foundation.js";

const DROPS = {
  stone: ["cobblestone"], deepslate: ["cobbled_deepslate"],
  coal_ore: ["coal"], iron_ore: ["raw_iron"], diamond_ore: ["diamond"],
  gold_ore: ["raw_gold"], copper_ore: ["raw_copper"], emerald_ore: ["emerald"],
  redstone_ore: ["redstone"], lapis_ore: ["lapis_lazuli"],
  grass_block: ["dirt"], gravel: ["flint"], melon: ["melon_slice"],
  potatoes: ["potato"], carrots: ["carrot"], beetroots: ["beetroot"]
};

function expectedDrops(block) {
  return [block.name, ...(DROPS[block.name.replace(/^deepslate_/, "")] ?? [])];
}

const DIRECTIONS = [[0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, -1, 0]];

export function digRisk(bot, pos, area) {
  const feet = bot.entity.position.floored();
  if (pos.x === feet.x && pos.z === feet.z && pos.y < feet.y) return "Below Alex";
  if (area?.structures.some(s => floorOf(s, pos) || [s.gate, s.bed, s.bed?.head].some(p =>
      samePoint(p, pos) || samePoint(p, pos.offset(0, 1, 0))) ||
      s.blocks.some(p => samePoint(p, pos) || samePoint(p, pos.offset(0, 1, 0))))) {
    return "Part of a build";
  }
  if (area?.garden?.some(p => samePoint(p, pos.offset(0, 1, 0)))) return "Garden soil";
  if (area?.grove?.some(p => samePoint(p, pos.offset(0, 1, 0)))) return "Tree plot soil";
  if (area?.cave?.room?.cells.some(cell => samePoint(cell, pos.offset(0, 1, 0)))) return "Workshop floor";
  for (const route of [area?.mine, area?.quarry, area?.cave, ...Object.values(area?.cave?.branches ?? {})]) {
    if (route && [route.entrance, ...route.route, route.next].some(p =>
      samePoint(p, pos.offset(0, 1, 0)))) return "Mine staircase support";
  }
  for (const [x, y, z] of DIRECTIONS) {
    const neighbor = bot.blockAt(pos.offset(x, y, z));
    if (!neighbor || ["lava", "water", "bubble_column", "magma_block", "fire", "soul_fire"].includes(neighbor.name) ||
        neighbor.getProperties?.().waterlogged === true) return "Liquid or unloaded neighbor";
    if (y === 1 && /sand$|gravel|anvil|concrete_powder|chest|furnace|crafting_table|torch|pointed_dripstone/.test(neighbor.name)) {
      return "Falling or supported block above";
    }
  }
  return null;
}

function harvestTool(bot, block) {
  const items = bot.inventory.items();
  const tools = block.harvestTools;
  if (!tools || !Object.keys(tools).length) {
    const tool = bot.pathfinder?.bestHarvestTool?.(block);
    return tool && remainingUses(tool) !== 1 ? tool : null;
  }
  const valid = items.filter(item => Object.hasOwn(tools, item.type));
  if (!valid.length) throw failure("NO_TOOL", "Missing harvest tool for " + block.name);
  const best = bot.pathfinder?.bestHarvestTool?.(block);
  const healthy = valid.filter(item => remainingUses(item) === null || remainingUses(item) > 5);
  const candidates = healthy.length ? healthy : valid;
  if (["stone", "deepslate"].includes(block.name)) {
    const stone = candidates.find(item => item.name === "stone_pickaxe");
    if (stone) return stone;
  }
  return candidates.find(item => item === best) ?? candidates[0];
}

export async function mineBlock(bot, action, area, steps) {
  const id = bot.registry.blocksByName[action.block]?.id;
  if (!id) throw failure("UNKNOWN_BLOCK", "Unknown block: " + action.block);
  const block = action.position ? bot.blockAt(asVec(action.position)) :
    bot.findBlock({ matching: id, maxDistance: action.maxDistance ?? 24 });
  if (block?.type !== id) throw failure("BLOCK_NOT_FOUND", "Missing " + action.block);
  const pos = block.position;
  if (/chest|barrel|furnace|shulker|spawner|tnt|bedrock|ender_portal/.test(block.name)) {
    throw failure("DANGER_ABORT", "Protected block");
  }
  const drops = expectedDrops(block);
  const room = bot.inventory.items().some(i => drops.includes(i.name) && i.count < i.stackSize);
  if (!freeSlots(bot) && !room) throw failure("INVENTORY_FULL", "No space for drops");
  const tool = harvestTool(bot, block);
  const face = await steps.approach(block, action.timeoutMs);
  const risk = digRisk(bot, pos, area);
  if (risk || findNearbyHostiles(bot, 6).length) throw failure("DANGER_ABORT", risk ?? "Hostiles nearby");
  if (tool && bot.heldItem !== tool) await steps.do(() => bot.equip(tool, "hand"));
  if (block.canHarvest && !block.canHarvest(bot.heldItem?.type ?? null)) {
    throw failure("NO_TOOL", "Harvest tool not equipped");
  }
  if (!bot.canDigBlock(block) || bot.blockAt(pos)?.name !== block.name) {
    throw failure("CANNOT_DIG", "Block unavailable");
  }
  const before = itemCounts(bot.inventory.items());
  const previous = visibleDrops(bot);
  await steps.do(() => bot.dig(block, true, face));
  if (bot.blockAt(pos)?.name === block.name) throw failure("CANNOT_DIG", "Block still present");
  if (bot.game.gameMode === "creative" || action.clearOnly) return;
  const collected = () => {
    const after = itemCounts(bot.inventory.items());
    return drops.some(name => (after[name] ?? 0) > (before[name] ?? 0));
  };
  if (await steps.until(collected, 650)) return;
  const drop = findDrop(bot, pos, drops, previous);
  if (drop) await approachDrop(bot, drop, steps, collected);
  if (!await steps.until(collected)) throw failure("NO_DROP", "Did not collect " + drops.join(" or "));
}
