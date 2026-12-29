import { aloneInOverworld, bedSpace, COLORS, intactBed, safeBed, sheepWool } from "../minecraft/bed.js";
import { point } from "./memory.js";
import { complete, isBlocked } from "./objectives.js";
import { plan, travel, WOODS } from "./resources.js";

const BEDS = COLORS.map(color => color + "_bed");
const WOOL = COLORS.map(color => color + "_wool");

export function furnishShelter(ctx, shelter) {
  const { bot, area, inv, shop, state } = ctx;
  if (!state.sleepWhenAlone || !shelter?.gate || !aloneInOverworld(bot)) return null;
  if (shelter.bed && intactBed(bot, shelter.bed)) {
    complete(area, "bed", "Furnish the shelter");
    return null;
  }
  const { clear, stand, foot } = bedSpace(bot, shelter);
  if (!clear || isBlocked(area, foot) || isBlocked(area, stand)) return null;
  delete shelter.bed;
  const bed = BEDS.find(item => shop.count(item));
  if (bed) {
    if (!bot.entity.position.floored().equals(stand)) return travel("Stand beside the bed site", stand, 0);
    return plan("Install " + bed, { type: "fit_bed", block: bed, position: point(foot) });
  }
  if (inv.free < 2) return null;
  const stored = shop.retrieve(BEDS);
  if (stored) return stored;
  const wool = WOOL.find(item => shop.count(item) >= 3);
  if (wool) {
    if (!WOODS.some(w => shop.count(w.plank) >= 3)) return shop.planks(3);
    return shop.craft(wool.replace(/_wool$/, "_bed"));
  }
  const supplies = shop.retrieve(WOOL, 3);
  if (supplies) return supplies;
  if (!shop.ironPick || bot.health < 16 || bot.food < 12) return null;
  const sheep = Object.values(bot.entities).flatMap(entity => {
    const item = sheepWool(bot, entity);
    if (!item || !entity.position || isBlocked(area, point(entity.position))) return [];
    const distance = entity.position.distanceTo(bot.entity.position);
    return distance <= 14 ? [{ entity, item, distance }] : [];
  }).sort((a, b) => shop.count(b.item) - shop.count(a.item) || a.distance - b.distance);
  if (!sheep.length) return null;
  if (!shop.count("shears")) return shop.make("shears");
  const { entity, item } = sheep[0];
  return plan("Shear sheep for " + item, {
    type: "shear", item, entityId: entity.id, position: point(entity.position)
  });
}

export function bedtime(ctx, shelter) {
  if (!ctx.state.sleepWhenAlone || !shelter?.bed || isBlocked(ctx.area, shelter.bed) ||
      !safeBed(ctx.bot, shelter) || Date.now() < (shelter.bed.nextTry ?? 0)) return null;
  shelter.bed.nextTry = Date.now() + 60000;
  return plan("Sleep until morning", { type: "sleep", position: point(shelter.bed), timeoutMs: 12000 });
}
