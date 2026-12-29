import { asVec } from "./steps.js";
import { hasFloor } from "./foundation.js";

// Mineflayer reports a mix of "mob", "hostile" and "animal" across versions.
// Use explicit names so we don't attack neutral mobs, pets or players.
const HOSTILES = new Set([
  "blaze", "bogged", "breeze", "cave_spider", "creaking", "creeper",
  "drowned", "elder_guardian", "ender_dragon", "endermite", "evoker",
  "ghast", "guardian", "hoglin", "husk", "magma_cube", "phantom",
  "piglin_brute", "pillager", "ravager", "shulker", "silverfish",
  "skeleton", "slime", "spider", "stray", "vex", "vindicator", "warden",
  "witch", "wither", "wither_skeleton", "zoglin", "zombie", "zombie_villager"
]);

const AVOID_FOODS = new Set([
  "chicken", "rotten_flesh", "spider_eye", "poisonous_potato", "pufferfish",
  "suspicious_stew", "chorus_fruit", "cake", "enchanted_golden_apple"
]);

export function findNearbyHostiles(bot, maxDistance = 12) {
  const pos = bot.entity?.position;
  if (!pos) return [];
  const threats = [];
  for (const entity of Object.values(bot.entities ?? {})) {
    if (!entity?.position || entity.isValid === false || entity.type === "player") continue;
    const name = entity.name?.toLowerCase();
    if (!HOSTILES.has(name)) continue;
    const distance = pos.distanceTo(entity.position);
    if (distance <= maxDistance) threats.push({ entity, name, distance });
  }
  return threats.sort((a, b) => a.distance - b.distance);
}

export function needsEscape(bot, threats = findNearbyHostiles(bot)) {
  return threats.some(({ name, distance }) =>
    distance <= 5 ||
    (distance <= 12 && ["skeleton", "stray", "pillager", "witch", "bogged", "blaze"].includes(name)) ||
    (distance <= 8 && (name === "creeper" || threats.length >= 2)) ||
    name === "warden" || name === "wither" || bot.health <= 12
  );
}

export function isFood(bot, name) {
  return !AVOID_FOODS.has(name) && bot.registry.foodsByName?.[name]?.foodPoints > 0;
}

export function findBestFoodItem(bot) {
  let best = null;
  let bestScore = -Infinity;
  for (const item of bot.inventory.items()) {
    if (!isFood(bot, item.name)) continue;
    const { foodPoints, saturation = 0 } = bot.registry.foodsByName[item.name];
    const missing = 20 - (bot.food ?? 0);
    // Save golden apples for emergencies. Prefer filling hunger without wasting food.
    const score = item.name === "golden_apple" ? (bot.health <= 8 ? 1000 : -1)
      : 100 * Math.min(missing, foodPoints) - 5 * Math.max(0, foodPoints - missing) + saturation;
    if (score > bestScore) {
      bestScore = score;
      best = item;
    }
  }
  return best;
}

export function isNight(bot) {
  const time = bot.time?.timeOfDay ?? 0;
  return String(bot.game?.dimension ?? "overworld").endsWith("overworld") &&
    time >= 13000 && time <= 23000;
}

// Start the walk home at sunset, about 50 seconds before tick 13000 at
// normal server speed. This is separate from permission to use a bed.
export function shelterReason(bot) {
  if (!["overworld", "minecraft:overworld"].includes(bot.game?.dimension ?? "overworld")) return null;
  if (isNight(bot)) return "Nightfall.";
  if (bot.rainState * bot.thunderState > 0.9) return "Thunderstorm.";
  if (bot.time?.timeOfDay >= 12000 && bot.time.timeOfDay < 13000) return "Sunset.";
  return null;
}

export function isDark(bot) {
  const pos = bot.entity?.position;
  if (!pos) return false;
  const light = bot.blockAt?.(pos)?.light;
  if (Number.isFinite(light) && light >= 8) return false;
  const ids = ["torch", "wall_torch", "lantern"]
    .map(name => bot.registry.blocksByName[name]?.id).filter(Number.isInteger);
  return !ids.length || !bot.findBlock({ matching: ids, maxDistance: 5 });
}

export function survivalMovements(bot, Movements) {
  class SurvivalMovements extends Movements {
    getBlock(...args) {
      const block = super.getBlock(...args);
      // Prismarine reports boundingBox="block" even on a fully open gate.
      // Respect the actual collision shape without opening third-party gates.
      if (block.name?.endsWith("_fence_gate") && block.shapes.length === 0 &&
          block.getProperties().open && !this.blocksToAvoid.has(block.type)) {
        block.safe = true;
        block.physical = false;
      }
      return block;
    }
  }
  const moves = new SurvivalMovements(bot);
  // Only explicit mining/building actions may change terrain.
  moves.canDig = false;
  moves.scafoldingBlocks = [];
  moves.allow1by1towers = false;
  moves.allowParkour = false;
  moves.maxDropDown = 3;
  moves.infiniteLiquidDropdownDistance = false;
  // Avoid crossing the aggro radius on the way to a safe destination. Limit
  // the entity scan during the pathfinder's inner loop, leaving escape routes
  // possible when every first step starts inside the danger zone.
  let expires = 0;
  let nearby = [];
  moves.exclusionAreasStep.push(block => {
    if (Date.now() >= expires) {
      nearby = findNearbyHostiles(bot, 48);
      expires = Date.now() + 250;
    }
    let penalty = 0;
    for (const { entity } of nearby) {
      const d = entity.position.distanceTo(block.position);
      if (d < 7) penalty += (7 - d) * 2;
    }
    return Math.min(40, penalty);
  });
  for (const name of ["magma_block", "campfire", "soul_campfire", "soul_fire", "cactus", "powder_snow",
    "sweet_berry_bush", "wither_rose", "pointed_dripstone"]) {
    const id = bot.registry.blocksByName[name]?.id;
    if (id) moves.blocksToAvoid.add(id);
  }
  return moves;
}

function shelterGate(bot, area, threats) {
  const shelter = area?.structures?.find(build => build.id === "shelter" && build.status === "complete");
  if (!shelter?.gate || !threats.length) return null;
  const inside = pos => Math.abs(Math.floor(pos.x) - shelter.x) <= 1 &&
    [shelter.z - 1, shelter.z].includes(Math.floor(pos.z)) &&
    [shelter.y, shelter.y + 1].includes(Math.floor(pos.y));
  if (!inside(bot.entity.position) || threats.some(t => inside(t.entity.position) ||
      ["vex", "warden", "wither", "ender_dragon"].includes(t.name))) return null;
  const gate = bot.blockAt(asVec(shelter.gate));
  if (gate?.name !== shelter.gate.name || !hasFloor(bot, shelter) ||
      !shelter.blocks.every(p => p.name === "torch" || bot.blockAt(asVec(p))?.name === p.name)) return null;
  return gate;
}

export function behindGate(bot, area, threats) {
  return shelterGate(bot, area, threats)?.getProperties().open === false;
}

// Bit zero of the Java entity flags is the burning state.
export function burning(bot) {
  return Boolean((bot.entity?.metadata?.[0] ?? 0) & 1);
}

export function shallowWater(bot, position) {
  const pos = asVec(position);
  const floor = bot.blockAt(pos.offset(0, -1, 0));
  if (floor?.boundingBox !== "block" || /magma|campfire|cactus|dripstone/.test(floor.name)) return false;
  return bot.blockAt(pos)?.name === "water" && ["air", "cave_air"].includes(bot.blockAt(pos.offset(0, 1, 0))?.name);
}

function findWater(bot, area, threats) {
  const id = bot.registry.blocksByName.water?.id;
  if (!id) return null;
  for (const position of bot.findBlocks({ matching: id, maxDistance: 6, count: 16 })) {
    if (Math.abs(position.y - bot.entity.position.y) > 2 || !shallowWater(bot, position)) continue;
    if (threats.some(t => position.distanceTo(t.entity.position) <= 8) ||
        area?.blocked?.some(p => position.equals(p) && p.until > Date.now())) continue;
    const { x, y, z } = position;
    return { type: "cool_off", position: { x, y, z } };
  }
  return null;
}

export function emergency(bot, area) {
  if (bot.entity?.isInLava || (bot.entity?.isInWater && bot.oxygenLevel <= 10)) {
    return { type: "surface", lava: Boolean(bot.entity.isInLava) };
  }
  const threats = findNearbyHostiles(bot, 14);
  if (!needsEscape(bot, threats)) {
    if (burning(bot) && !bot.entity.isInWater) return findWater(bot, area, threats);
    return null;
  }
  const gate = shelterGate(bot, area, threats);
  if (gate) {
    if (gate.getProperties().open === false) return null;
    const { x, y, z } = gate.position;
    const blocked = area.blocked?.some(p => p.x === x && p.y === y && p.z === z && p.until > Date.now());
    if (!blocked && !threats.some(t => t.entity.position.floored().equals(gate.position))) {
      return { type: "toggle_gate", block: gate.name, position: { x, y, z }, open: false };
    }
  }
  const radius = threats.some(t => ["skeleton", "stray", "pillager", "warden"].includes(t.name)) ? 16 : 12;
  return { type: "flee_hostiles", maxDistance: 14, fleeDistance: radius, durationMs: 6500 };
}

// A threat at a destination matters even after Alex escapes its melee range.
// Re-check the actual entity positions on every decision so a cleared route can
// reopen immediately. A wall between the bot and the destination is not proof
// that the destination itself is safe.
export function routeThreat(bot, action, state) {
  const target = action.position ?? action.table ??
    (action.type === "goto_waypoint" ? state.waypoints[action.name] : action);
  if (!Number.isFinite(target?.x)) return null;
  const radius = Math.max(0, action.radius ?? 0);
  for (const { entity, name } of findNearbyHostiles(bot, 64)) {
    const ranged = ["skeleton", "stray", "pillager", "witch", "bogged", "blaze", "warden"].includes(name);
    if (entity.position.distanceTo(target) <= (ranged ? 15 : 8) + radius) return name;
  }
  return null;
}
