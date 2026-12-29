import { asVec } from "../minecraft/steps.js";
import { digRisk } from "../minecraft/mining.js";
import { isAir, solid } from "../minecraft/placement.js";
import { markMerged, point, samePoint } from "./memory.js";
import { isBlocked } from "./objectives.js";
import { saplingFor } from "./grove.js";

export const WOODS = ["oak", "birch", "spruce", "jungle", "acacia", "dark_oak",
  "mangrove", "cherry", "pale_oak", "crimson", "warped"].map(kind => ({
    log: kind + (["crimson", "warped"].includes(kind) ? "_stem" : "_log"),
    plank: kind + "_planks"
  }));
export const LOGS = WOODS.map(w => w.log);
export const STONE = ["stone", "deepslate"];
export const COAL = ["coal_ore", "deepslate_coal_ore"];
export const IRON = ["iron_ore", "deepslate_iron_ore"];
export const DIAMOND = ["diamond_ore", "deepslate_diamond_ore"];
const FACES = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [-1, 0, 0], [0, 0, -1], [0, -1, 0]];

export function plan(summary, action) {
  return { summary, actions: [action] };
}

export function travel(summary, pos, radius = 2) {
  return plan(summary, { type: "move_to", ...point(pos), radius, timeoutMs: 25000 });
}

export function nearestKnown(bot, records, predicate) {
  const pos = bot.entity.position;
  return records.filter(predicate).sort((a, b) => pos.distanceTo(a) - pos.distanceTo(b))[0];
}

export function reconcileRecords(bot, area) {
  for (const key of ["stations", "chests", "resources"]) {
    area[key] = area[key].filter(record => {
      const block = bot.blockAt(asVec(record), false);
      if (!block) return true;
      if (block.name !== record.name) return false;
      if (key === "chests") {
        const type = block.getProperties?.().type;
        if (type === "left" || type === "right") markMerged(record);
        else if (type === "single") delete record.merged;
      }
      return true;
    });
  }
}

function remember(area, block) {
  if (STONE.includes(block.name)) return;
  if (area.resources.some(p => samePoint(p, block.position))) return;
  area.resources.unshift({ ...point(block.position), name: block.name, seenAt: Date.now() });
  area.resources.splice(64);
}

// Scope expensive block scans to one decision. Ignore sealed ores, unsupported
// digs and cooled-down targets. A failed tree must not block other wood types.
export function createSurvey(bot, area) {
  const cache = new Map();
  function find(names, distance = 24, accept = () => true) {
    const key = names.join(",") + ":" + distance;
    if (!cache.has(key)) {
      const ids = names.map(name => bot.registry.blocksByName[name]?.id).filter(Number.isInteger);
      const positions = ids.length ? bot.findBlocks({ matching: ids, maxDistance: distance, count: 48 }) : [];
      cache.set(key, positions);
    }
    for (const pos of cache.get(key)) {
      if (isBlocked(area, pos)) continue;
      const block = bot.blockAt(pos);
      if (!block || !names.includes(block.name) || !accept(block)) continue;
      if (!FACES.some(([x, y, z]) => isAir(bot.blockAt(pos.offset(x, y, z))))) continue;
      if (digRisk(bot, pos, area)) continue;
      remember(area, block);
      return block;
    }
    return null;
  }

  function mine(names, distance, accept) {
    const block = find(names, distance, accept);
    if (block) return plan("Collect " + block.name, {
      type: "mine_block", block: block.name, position: point(block.position), timeoutMs: 20000,
      sapling: saplingFor(bot, block)
    });
    const target = nearestKnown(bot, area.resources, entry =>
      names.includes(entry.name) && !isBlocked(area, entry) && !bot.blockAt(asVec(entry)));
    if (target) return travel("Revisit known " + target.name, target, 4);
    return null;
  }
  return { find, mine };
}

const SAFE_TERRAIN = new Set(["stone", "deepslate", "tuff", "dirt", "grass_block",
  "granite", "andesite", "diorite", "calcite", "coal_ore", "iron_ore",
  "deepslate_coal_ore", "deepslate_iron_ore", "copper_ore", "deepslate_copper_ore",
  "gold_ore", "deepslate_gold_ore", "redstone_ore", "deepslate_redstone_ore",
  "lapis_ore", "deepslate_lapis_ore", ...DIAMOND]);

// Inspect the whole column first so clearing the upper block cannot commit
// Alex to a step with an unsafe floor, unsupported tool or unknown material.
export function excavation(bot, area, dest, height = 2) {
  const below = bot.blockAt(dest.offset(0, -1, 0));
  if (isBlocked(area, dest) || !solid(below) || !SAFE_TERRAIN.has(below.name)) return { blocked: true };
  let next;
  for (let dy = height - 1; dy >= 0; dy--) {
    const block = bot.blockAt(dest.offset(0, dy, 0));
    if (isAir(block)) continue;
    if (!SAFE_TERRAIN.has(block?.name) || isBlocked(area, block.position) ||
        digRisk(bot, block.position, area)) return { blocked: true };
    const tools = block.harvestTools;
    if (tools && Object.keys(tools).length && !bot.inventory.items().some(i => Object.hasOwn(tools, i.type))) {
      return { blocked: true };
    }
    next ??= block;
  }
  return { next };
}

// Descend one step at a time. Never dig below Alex or step into an unseen hole.
export function tunnelStep(bot, area, targetY, toward) {
  const origin = bot.entity.position.floored();
  const directions = [[1, 0], [0, 1], [-1, 0], [0, -1]];
  const options = directions.map(([x, z]) => origin.offset(x, 0, z));
  if (toward) options.sort((a, b) => a.distanceTo(toward) - b.distanceTo(toward));
  for (const adjacent of options) {
    if (toward && adjacent.distanceTo(toward) >= origin.distanceTo(toward)) continue;
    const dest = adjacent.offset(0, origin.y > targetY ? -1 : 0, 0);
    const { blocked, next } = excavation(bot, area, dest, dest.y === adjacent.y ? 2 : 3);
    if (blocked) continue;
    if (!next) return travel("Step into the cleared passage", dest, 0);
    return plan("Clear staircase " + next.name, {
      type: "mine_block", position: point(next.position), block: next.name, timeoutMs: 8000
    });
  }
  return null;
}

export function recordSurvey(bot, area, sector) {
  if (!Number.isInteger(sector) || sector < 0 || sector >= 24) return;
  const survey = createSurvey(bot, area);
  const resources = [];
  for (const names of [LOGS, COAL, IRON, DIAMOND, ["melon", "hay_block"]]) {
    const block = survey.find(names, 12);
    if (block) resources.push(block.name);
  }
  area.sectors ??= {};
  area.sectors[sector] = { ...point(bot.entity.position), at: Date.now(), resources };
}
