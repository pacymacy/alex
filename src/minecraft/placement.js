import { Vec3 } from "vec3";
import { failure, asVec, goals } from "./steps.js";
import { rememberStation } from "../runtime/memory.js";
import { itemCounts } from "./inventory.js";

const DOWN = new Vec3(0, -1, 0);
const SIDES = [new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)];
const INTERACTIVE = /chest|barrel|furnace|crafting_table|shulker_box|door|fence_gate|button|lever|hopper|anvil|bed$|dispenser|dropper|smoker/;

export function isAir(block) {
  return block?.name === "air" || block?.name === "cave_air";
}

export function solid(block) {
  return block?.boundingBox === "block" && !INTERACTIVE.test(block.name) &&
    (!block.shapes || block.shapes.some(shape => shape[4] === 1));
}

// Walking on farmland or a dirt path puts the bot's feet one sixteenth
// below the surrounding grass. Its target placement layer is still above it.
export function placementOrigin(bot) {
  const feet = bot.entity.position.floored();
  const ground = bot.blockAt(feet);
  return ["farmland", "dirt_path", "grass_path"].includes(ground?.name) ? feet.offset(0, 1, 0) : feet;
}

function available(bot, pos, name) {
  if (!isAir(bot.blockAt(pos))) return false;
  if (name === "chest") {
    if (!isAir(bot.blockAt(pos.offset(0, 1, 0)))) return false;
    if (SIDES.some(dir => bot.blockAt(pos.plus(dir))?.name === "chest")) return false;
  }
  return true;
}

export function nearbyPlacement(bot, name, reserved = []) {
  const origin = placementOrigin(bot);
  const options = [];
  for (let x = -2; x <= 2; x++) {
    for (let z = -2; z <= 2; z++) {
      if (x === 0 && z === 0) continue;
      const pos = origin.offset(x, 0, z);
      if (reserved.some(p => pos.equals(p))) continue;
      if (!solid(bot.blockAt(pos.plus(DOWN))) || !available(bot, pos, name)) continue;
      options.push(pos);
    }
  }
  return options.sort((a, b) => a.distanceTo(origin) - b.distanceTo(origin))[0];
}

export async function placeBlock(bot, action, area, steps) {
  const name = action.block;
  const item = bot.inventory.items().find(i => i.name === name);
  if (!item || !bot.registry.blocksByName[name]) throw failure("INVALID_INPUT", "Missing block: " + name);
  const reserved = area?.structures.flatMap(s => s.id === "shelter"
    ? [...s.blocks, ...[0, 1, 2].map(z => ({ x: s.x, y: s.y, z: s.z + z }))] : s.blocks) ?? [];
  const pos = action.position ? asVec(action.position) : nearbyPlacement(bot, name, reserved);
  if (!pos || !available(bot, pos, name)) throw failure("PLACEMENT_FAILED", "No clear placement site");
  const faces = (name === "torch" || action.shelterGate || action.sapling || action.floorOnly ? [DOWN] : [DOWN, ...SIDES])
    .filter(face => solid(bot.blockAt(pos.plus(face))));
  if (!faces.length) throw failure("PLACEMENT_FAILED", "No solid support");
  const goal = new goals.GoalPlaceBlock(pos, bot.world, { range: 4.25, faces });
  const hit = await steps.align(goal, () => {
    if (goal.isStandingIn(bot.entity.position.floored())) return null;
    const head = bot.entity.position.offset(0, bot.entity.eyeHeight ?? 1.62, 0);
    return goal.getFaceAndRef(head);
  }, 12000);
  if (!hit || !available(bot, pos, name) || goal.isStandingIn(bot.entity.position.floored())) {
    throw failure("PLACEMENT_FAILED", "Placement obstructed");
  }
  const reference = bot.blockAt(hit.ref);
  const before = itemCounts(bot.inventory.items())[name];
  await steps.do(() => bot.equip(item, "hand"));
  if (bot.heldItem?.name !== name || !available(bot, pos, name)) {
    throw failure("PLACEMENT_FAILED", "Placement conditions changed");
  }
  await steps.do(() => bot.placeBlock(reference, hit.face.scaled(-1)));
  const confirmed = await steps.until(() =>
    bot.blockAt(pos)?.name === name &&
    (bot.game.gameMode === "creative" || (itemCounts(bot.inventory.items())[name] ?? 0) < before)
  );
  if (!confirmed) throw failure("PLACEMENT_FAILED", "Block or inventory update missing: " + name);
  if (area) rememberStation(area, name, pos);
  return bot.blockAt(pos);
}
