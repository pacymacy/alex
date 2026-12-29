import { Vec3 } from "vec3";
import { failure, asVec, goals } from "./steps.js";
import { isAir } from "./placement.js";
import { itemCounts } from "./inventory.js";
import { visibleDrops, findDrop, approachDrop } from "./drops.js";

export const CROPS = {
  wheat: { seed: "wheat_seeds", food: "wheat", mature: 7 },
  carrots: { seed: "carrot", food: "carrot", mature: 7 },
  potatoes: { seed: "potato", food: "potato", mature: 7 },
  beetroots: { seed: "beetroot_seeds", food: "beetroot", mature: 3 },
  sweet_berry_bush: { seed: "sweet_berries", food: "sweet_berries", mature: 3 }
};
export const GRASS = ["short_grass", "grass", "tall_grass"];
export const SOIL = ["grass_block", "dirt", "farmland"];
export const mature = block => Object.hasOwn(CROPS, block?.name) &&
  Number(block.getProperties().age) >= CROPS[block.name].mature;

async function getClose(bot, pos, steps) {
  // Farmland is slightly lower than a full block. A grid-based goal can
  // miss by one Y cell, even though Alex is already in reach of the crop.
  await steps.align(new goals.GoalNear(pos.x, pos.y, pos.z, 2), () => {
    const eyes = bot.entity.position.offset(0, bot.entity.eyeHeight ?? 1.62, 0);
    const ray = pos.offset(0.5, 0.5, 0.5).minus(eyes);
    const distance = ray.norm();
    if (distance > 3.9) return false;
    const hit = bot.world.raycast(eyes, ray.normalize(), distance);
    return !hit || hit.position.equals(pos);
  }, 12000);
}

async function collect(bot, pos, name, before, steps, previous) {
  const gained = () => (itemCounts(bot.inventory.items())[name] ?? 0) > before;
  if (await steps.until(gained, 600)) return true;
  const drop = findDrop(bot, pos, [name], previous);
  if (!drop) return false;
  await approachDrop(bot, drop, steps, gained);
  return steps.until(gained);
}

export async function tendCrop(bot, action, steps) {
  const pos = asVec(action.position);
  await getClose(bot, pos, steps);
  const block = bot.blockAt(pos);
  const previous = visibleDrops(bot);
  if (action.type === "gather_seeds") {
    if (!GRASS.includes(block?.name) || !bot.canDigBlock(block)) throw failure("BLOCK_NOT_FOUND", "Grass missing");
    const count = itemCounts(bot.inventory.items()).wheat_seeds ?? 0;
    await steps.do(() => bot.dig(block, true));
    if (bot.blockAt(pos)?.name === block.name) throw failure("CANNOT_DIG", "Grass still present");
    // Most grass drops no seeds. A clear tile is progress either way.
    await collect(bot, pos, "wheat_seeds", count, steps, previous);
    return;
  }
  if (action.type === "fertilize") {
    if (block?.name !== action.crop || mature(block)) throw failure("BLOCK_NOT_FOUND", "Crop changed");
    const meal = bot.inventory.items().find(item => item.name === "bone_meal");
    if (!meal) throw failure("UNKNOWN_ITEM", "Missing bone meal");
    const before = itemCounts(bot.inventory.items()).bone_meal;
    await steps.do(() => bot.equip(meal, "hand"));
    await steps.do(() => bot.activateBlock(block));
    if (!await steps.until(() => (itemCounts(bot.inventory.items()).bone_meal ?? 0) < before)) {
      throw failure("PLACEMENT_FAILED", "Bone meal not applied");
    }
    return;
  }
  if (action.type === "harvest") {
    if (block?.name !== action.crop || !mature(block)) throw failure("BLOCK_NOT_FOUND", "Plant no longer ripe");
    const { food, seed } = CROPS[block.name];
    const before = itemCounts(bot.inventory.items());
    if (block.name === "sweet_berry_bush") await steps.do(() => bot.activateBlock(block));
    else await steps.do(() => bot.dig(block, true));
    if (!await collect(bot, pos, food, before[food] ?? 0, steps, previous)) throw failure("NO_DROP", "Missing harvest");
    if (seed !== food && findDrop(bot, pos, [seed])) {
      await collect(bot, pos, seed, before[seed] ?? 0, steps, previous);
    }
    return;
  }
  const soilPos = pos.offset(0, -1, 0);
  let soil = bot.blockAt(soilPos);
  if (!SOIL.includes(soil?.name) || !isAir(block)) throw failure("PLACEMENT_FAILED", "Plot obstructed");
  if (soil.name !== "farmland") {
    const hoe = bot.inventory.items().find(item => item.name.endsWith("_hoe"));
    if (!hoe) throw failure("NO_TOOL", "Need a hoe");
    await steps.do(() => bot.equip(hoe, "hand"));
    await steps.do(() => bot.activateBlock(soil));
    if (!await steps.until(() => bot.blockAt(soilPos)?.name === "farmland")) {
      throw failure("PLACEMENT_FAILED", "Soil not tilled");
    }
    soil = bot.blockAt(soilPos);
  }
  const seed = bot.inventory.items().find(item => item.name === CROPS[action.crop].seed);
  if (!seed) throw failure("UNKNOWN_ITEM", "Missing seeds");
  await steps.do(() => bot.equip(seed, "hand"));
  await steps.do(() => bot.placeBlock(soil, new Vec3(0, 1, 0)));
  if (bot.blockAt(pos)?.name !== action.crop) throw failure("PLACEMENT_FAILED", "Seedling missing");
}
