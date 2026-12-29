import { asVec, failure, goals } from "./steps.js";
import { isAir, placeBlock, solid } from "./placement.js";
import { findNearbyHostiles, isNight } from "./survival.js";
import { itemCounts } from "./inventory.js";
import { approachDrop, findDrop, visibleDrops } from "./drops.js";
import { point, samePoint } from "../runtime/memory.js";
import { hasFloor } from "./foundation.js";

export const COLORS = ["white", "orange", "magenta", "light_blue", "yellow", "lime", "pink", "gray",
  "light_gray", "cyan", "purple", "blue", "brown", "green", "red", "black"];

export function aloneInOverworld(bot) {
  if (!["overworld", "minecraft:overworld"].includes(bot.game?.dimension) ||
      bot.game.bedWorks === false || bot.registry.dimensionsByName?.overworld?.bedWorks === false) return false;
  const players = Object.keys(bot.players ?? {});
  return players.length === 1 && players[0] === bot.username &&
    !Object.values(bot.entities ?? {}).some(e => e?.type === "player" && e.id !== bot.entity.id && e.isValid !== false);
}

export function sheepWool(bot, sheep) {
  if (sheep?.name !== "sheep" || sheep.isValid === false || !sheep.metadata || sheep.customName) return null;
  const keys = bot.registry.entitiesByName.sheep?.metadataKeys;
  if (!keys?.includes("wool") || !keys.includes("baby") || sheep.metadata[keys.indexOf("baby")] ||
      sheep.metadata[keys.indexOf("custom_name")]) return null;
  // Default values can be absent until the first entity metadata change.
  const flags = sheep.metadata[keys.indexOf("wool")] ?? 0;
  if (flags & 16) return null;
  return COLORS[flags & 15] + "_wool";
}

export async function shear(bot, action, steps) {
  const sheep = bot.entities[action.entityId];
  if (sheepWool(bot, sheep) !== action.item) throw failure("NO_TARGET", "Sheep moved or changed");
  await steps.move(new goals.GoalFollow(sheep, 2), 9000);
  const shears = bot.inventory.items().find(i => i.name === "shears");
  if (!shears) throw failure("NO_TOOL", "Need shears");
  await steps.do(() => bot.equip(shears, "hand"));
  const target = sheep.position.offset(0, 0.8, 0);
  await steps.do(() => bot.lookAt(target, true));
  const eyes = bot.entity.position.offset(0, bot.entity.eyeHeight ?? 1.62, 0);
  const ray = target.minus(eyes);
  if (!aloneInOverworld(bot) || sheepWool(bot, sheep) !== action.item || bot.heldItem?.name !== "shears" ||
      findNearbyHostiles(bot, 10).length || ray.norm() > 3 || bot.world.raycast(eyes, ray.normalize(), ray.norm())) {
    throw failure("DANGER_ABORT", "Cannot safely reach this sheep");
  }
  const count = () => itemCounts(bot.inventory.items())[action.item] ?? 0;
  const before = count();
  const previous = visibleDrops(bot);
  await steps.do(() => bot.useOn(sheep));
  if (await steps.until(() => count() > before, 700)) return;
  const drop = findDrop(bot, sheep.position, [action.item], previous);
  if (drop) await approachDrop(bot, drop, steps, () => count() > before);
  if (!await steps.until(() => count() > before)) throw failure("NO_DROP", "Wool not collected");
}

// Place the foot on the back row while looking east from the torch.
// Both halves stay clear of the doorway and the middle standing space.
export function bedSpace(bot, shelter) {
  const foot = asVec(shelter).offset(0, 0, -1);
  const head = foot.offset(1, 0, 0);
  const stand = foot.offset(-1, 0, 0);
  const clear = [foot, head].every(p => isAir(bot.blockAt(p)) &&
    isAir(bot.blockAt(p.offset(0, 1, 0))) && solid(bot.blockAt(p.offset(0, -1, 0))));
  return { foot, head, stand, clear };
}

export function intactBed(bot, bed) {
  const foot = bot.blockAt(asVec(bed));
  const head = bot.blockAt(asVec(bed.head));
  return foot?.name === bed.name && head?.name === bed.name &&
    foot.getProperties().part === "foot" && head.getProperties().part === "head" &&
    [foot, head].every(b => b.getProperties().facing === "east");
}

export async function fitBed(bot, action, area, steps) {
  const shelter = area.structures.find(s => s.id === "shelter");
  if (!shelter || !aloneInOverworld(bot) || !action.block.endsWith("_bed")) {
    throw failure("DANGER_ABORT", "Cannot install bed here");
  }
  const { foot, head, stand, clear } = bedSpace(bot, shelter);
  if (!clear || !samePoint(action.position, foot) || !bot.entity.position.floored().equals(stand)) {
    throw failure("PLACEMENT_FAILED", "Bed site changed");
  }
  await placeBlock(bot, { ...action, floorOnly: true }, area, steps);
  const bed = { ...point(foot), head: point(head), name: action.block, nights: 0 };
  if (!await steps.until(() => intactBed(bot, bed))) throw failure("PLACEMENT_FAILED", "Missing bed half");
  shelter.bed = bed;
}

export function safeBed(bot, shelter) {
  const bed = shelter?.bed;
  if (!bed || !shelter.gate || !isNight(bot) || !aloneInOverworld(bot) || !intactBed(bot, bed) ||
      bot.isSleeping || findNearbyHostiles(bot, 16).length) return false;
  const pos = bot.entity.position.floored();
  if (pos.y !== shelter.y || Math.abs(pos.x - shelter.x) > 1 || ![shelter.z - 1, shelter.z].includes(pos.z)) return false;
  const gate = bot.blockAt(asVec(shelter.gate));
  if (gate?.name !== shelter.gate.name || gate.getProperties().open !== false) return false;
  return !bot.blockAt(asVec(bed.head)).getProperties().occupied && hasFloor(bot, shelter) &&
    shelter.blocks.every(p => bot.blockAt(asVec(p))?.name === p.name);
}

export async function sleepInBed(bot, action, area, steps) {
  const shelter = area.structures.find(s => s.id === "shelter");
  if (!safeBed(bot, shelter) || !samePoint(action.position, shelter.bed)) {
    throw failure("DANGER_ABORT", "Bed or surroundings changed");
  }
  const bed = shelter.bed;
  try {
    await steps.do(() => bot.sleep(bot.blockAt(asVec(bed))));
    const awake = await steps.until(() => !bot.isSleeping || !aloneInOverworld(bot) ||
      findNearbyHostiles(bot, 16).length > 0, 9000);
    if (!awake || bot.isSleeping || !await steps.until(() => !isNight(bot))) {
      throw failure("DANGER_ABORT", "Sleep interrupted");
    }
    bed.nights++;
    bed.lastSleptAt = Date.now();
  } finally {
    if (bot.isSleeping) await bot.wake().catch(() => {});
  }
}
