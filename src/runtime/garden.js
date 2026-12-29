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
    area.stations.concat(area.chests).some(s => s.x === pos.x && s.z === pos.z);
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

function site(ctx) {
  const { bot, area, home } = ctx;
  for (const water of nearby(bot, ["water"], 16)) {
    if (water.distanceTo(home) > 18 || Math.abs(water.y - home.y) > 3) continue;
    for (const dx of [-2, 0, 2]) {
      for (const dz of [-2, 0, 2]) {
        const pos = water.offset(dx, 1, dz);
        if (reserved(area, pos) || isBlocked(area, pos) || pos.distanceTo(home) < 3) continue;
        if (area.garden.some(tile => samePoint(tile, pos))) continue;
        if (!SOIL.includes(bot.blockAt(pos.offset(0, -1, 0))?.name)) continue;
        if (!isAir(bot.blockAt(pos)) || !isAir(bot.blockAt(pos.offset(0, 1, 0)))) continue;
        const light = bot.blockAt(pos).skyLight;
        if (light !== undefined && light < 9) continue;
        return point(pos);
      }
    }
  }
  return null;
}

function planting(ctx, pos, crop) {
  const { bot, shop, inv } = ctx;
  if (!inv.items[CROPS[crop].seed]) return null;
  if (bot.blockAt(asVec(pos).offset(0, -1, 0))?.name !== "farmland" &&
      !Object.keys(inv.items).some(name => name.endsWith("_hoe"))) return shop.make("wooden_hoe");
  return plan("Plant " + crop, { type: "plant", crop, position: point(pos) });
}

export function tendGarden(ctx, expand = false) {
  const { bot, area, shop, inv, cave, underground } = ctx;
  area.garden ??= [];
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
    } else plot.status = block.name === plot.crop ? "growing" : "obstructed";
  }
  if (area.garden.some(tile => tile.status === "growing")) complete(area, "garden", "Plant a garden");
  if (!expand || area.garden.length >= 6 || (cave && underground) || !shop.hasPick) return null;
  const pos = site(ctx);
  if (!pos) return null;
  for (const crop of ["wheat", "carrots", "potatoes", "beetroots"]) {
    if (!inv.items[CROPS[crop].seed]) continue;
    const next = planting(ctx, pos, crop);
    if (next) return next;
  }
  if (area.garden.length) return null;
  const grass = nearby(bot, GRASS, 12).find(p => !isBlocked(area, p) && !reserved(area, p));
  return grass ? plan("Gather wheat seeds", { type: "gather_seeds", position: point(grass) }) : null;
}

export function forage(ctx) {
  const { bot, area } = ctx;
  const target = nearby(bot, Object.keys(CROPS), 18).find(p => !isBlocked(area, p) && mature(bot.blockAt(p)));
  if (!target) return null;
  const crop = bot.blockAt(target).name;
  return plan("Harvest " + crop, { type: "harvest", crop, position: point(target) });
}
