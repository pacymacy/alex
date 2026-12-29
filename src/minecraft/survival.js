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
  const moves = new Movements(bot);
  // Only explicit mining/building actions may change terrain.
  moves.canDig = false;
  moves.scafoldingBlocks = [];
  moves.allow1by1towers = false;
  moves.allowParkour = false;
  moves.maxDropDown = 3;
  moves.infiniteLiquidDropdownDistance = false;
  for (const name of ["magma_block", "campfire", "soul_campfire", "soul_fire", "cactus", "powder_snow", "sweet_berry_bush"]) {
    const id = bot.registry.blocksByName[name]?.id;
    if (id) moves.blocksToAvoid.add(id);
  }
  return moves;
}

export function emergency(bot) {
  if (bot.entity?.isInLava || (bot.entity?.isInWater && bot.oxygenLevel <= 10)) {
    return { type: "surface", lava: Boolean(bot.entity.isInLava) };
  }
  const threats = findNearbyHostiles(bot, 14);
  if (!needsEscape(bot, threats)) return null;
  const radius = threats.some(t => ["skeleton", "stray", "pillager", "warden"].includes(t.name)) ? 16 : 12;
  return { type: "flee_hostiles", maxDistance: 14, fleeDistance: radius, durationMs: 6500 };
}
