import { CROPS, GRASS, SOIL, mature } from "../minecraft/farming.js";
import { isAir, nearbyPlacement, solid } from "../minecraft/placement.js";
import { asVec } from "../minecraft/steps.js";
import { point, samePoint } from "./memory.js";
import { complete, isBlocked } from "./objectives.js";
import { plan } from "./resources.js";

function nearby(bot, names, radius) {
  const ids = names.map(name => bot.registry.blocksByName[name]?.id).filter(Number.isInteger);
  if (!ids.length) return [];
  return bot.findBlocks({ matching: ids, maxDistance: radius, count: 32 });
}

function reserved(area, pos) {
  return area.structures.some(s => Math.abs(pos.x - s.x) <= 3 && Math.abs(pos.z - s.z) <= 3) ||
    area.stations.concat(area.chests, area.grove ?? []).some(s => s.x === pos.x && s.z === pos.z) ||
    [area.mine, area.quarry].some(mine => mine && asVec(mine.entrance).distanceTo(pos) < 3);
}

// On a grassy plain there may be no immediately clear station position.
// Only clear ordinary grass over a usable floor, leaving crops and builds alone.
export function clearWorkshopSite(ctx, name) {
  const { bot, area } = ctx;
  if (!bot.entity.position.floored || nearbyPlacement(bot, name, area.structures.flatMap(s => s.blocks))) return null;
  const origin = bot.entity.position.floored();
  for (const pos of nearby(bot, GRASS, 3)) {
    if (pos.equals(origin) || pos.y !== origin.y || reserved(area, pos) || isBlocked(area, pos)) continue;
    if (Math.abs(pos.x - origin.x) > 2 || Math.abs(pos.z - origin.z) > 2) continue;
    if (!solid(bot.blockAt(pos.offset(0, -1, 0)))) continue;
    return plan("Clear grass for the workshop", { type: "gather_seeds", position: point(pos) });
  }
  return null;
}

const IRRIGATED = [];
for (let x = -4; x <= 4; x++) {
  for (let z = -4; z <= 4; z++) {
    if (x || z) IRRIGATED.push([x, z]);
  }
}
IRRIGATED.sort(([x, z], [a, b]) => x * x + z * z - a * a - b * b);

function site(ctx) {
  const { bot, area, home } = ctx;
  const checked = new Set();
  let grassy;
  for (const water of nearby(bot, ["water"], 16).slice(0, 8)) {
    if (water.distanceTo(home) > 18 || Math.abs(water.y - home.y) > 3) continue;
    for (const [dx, dz] of IRRIGATED) {
      const pos = water.offset(dx, 1, dz);
      if (checked.has(pos.toString())) continue;
      checked.add(pos.toString());
      if (reserved(area, pos) || isBlocked(area, pos) || pos.distanceTo(home) < 3) continue;
      if (area.garden.some(tile => samePoint(tile, pos))) continue;
      if (!SOIL.includes(bot.blockAt(pos.offset(0, -1, 0))?.name)) continue;
      const tile = bot.blockAt(pos);
      if (!tile || (tile.skyLight !== undefined && tile.skyLight < 9)) continue;
      if (!isAir(bot.blockAt(pos.offset(0, 1, 0)))) continue;
      if (isAir(tile)) return point(pos);
      if (GRASS.includes(tile.name)) grassy ??= point(pos);
    }
  }
  return grassy;
}

function planting(ctx, pos, crop) {
  const { bot, shop, inv } = ctx;
  if (!inv.items[CROPS[crop].seed]) return null;
  if (CROPS[crop].seed === CROPS[crop].food && inv.food <= 1 && bot.food < 18) return null;
  if (GRASS.includes(bot.blockAt(asVec(pos))?.name)) {
    return plan("Clear grass for crops", { type: "gather_seeds", position: point(pos) });
  }
  if (bot.blockAt(asVec(pos).offset(0, -1, 0))?.name !== "farmland" &&
      !Object.keys(inv.items).some(name => name.endsWith("_hoe"))) return shop.make("wooden_hoe");
  return plan("Plant " + crop, { type: "plant", crop, position: point(pos) });
}

export function tendGarden(ctx) {
  const { bot, area, shop, inv } = ctx;
  area.garden ??= [];
  let growing;
  if (inv.items.wheat_seeds) delete area.seedSearch;
  for (const plot of area.garden) {
    const block = bot.blockAt(asVec(plot));
    if (!block || isBlocked(area, plot)) continue;
    if (block.name === plot.crop && mature(block)) {
      plot.status = "ripe";
      return plan("Harvest " + plot.crop, { type: "harvest", crop: plot.crop, position: point(plot) });
    }
    if (isAir(block)) {
      plot.status = "empty";
      const next = planting(ctx, plot, plot.crop);
      if (next) return next;
    } else if (block.name === plot.crop) {
      plot.status = "growing";
      growing ??= plot;
    } else plot.status = "obstructed";
  }
  if (growing) {
    complete(area, "garden", "Plant a garden");
    const boost = inv.food < 3 && !inv.items.hay_block && !(inv.items.wheat >= 3);
    if (boost && inv.items.bone_meal) {
      return plan("Fertilize " + growing.crop, { type: "fertilize", crop: growing.crop, position: point(growing) });
    }
    if (boost && inv.items.bone && inv.free) return shop.craft("bone_meal", 3);
  }
  return null;
}

export function expandGarden(ctx) {
  const { bot, area, shop, inv, cave, underground } = ctx;
  if ((cave && underground) || !shop.hasPick || inv.free < 2) return null;
  const emptyWheat = area.garden.some(tile =>
    tile.crop === "wheat" && tile.status === "empty" && !isBlocked(area, tile) && isAir(bot.blockAt(asVec(tile))));
  if (!emptyWheat) {
    if (area.garden.length >= 6) return null;
    const pos = site(ctx);
    if (!pos) return null;
    for (const crop of ["wheat", "carrots", "potatoes", "beetroots"]) {
      const next = planting(ctx, pos, crop);
      if (next) return next;
    }
  }
  const seeds = shop.retrieve(["wheat_seeds"], 6);
  if (seeds) return seeds;
  if (area.seedSearch?.retryAt > Date.now()) return null;
  const grass = nearby(bot, GRASS, 12).find(p => !isBlocked(area, p) && !reserved(area, p));
  return grass ? plan("Gather wheat seeds", { type: "gather_seeds", seekSeeds: true, position: point(grass) }) : null;
}

export function forage(ctx) {
  const { bot, area } = ctx;
  const target = nearby(bot, Object.keys(CROPS), 18).find(p => !isBlocked(area, p) && mature(bot.blockAt(p)));
  if (!target) return null;
  const crop = bot.blockAt(target).name;
  return plan("Harvest " + crop, { type: "harvest", crop, position: point(target) });
}
