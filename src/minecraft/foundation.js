import { asVec } from "./steps.js";

const unstable = /leaves|ice$|cactus|magma|campfire|sand$|gravel|powder|_ore$|chest|furnace|crafting_table|barrel|shulker_box/;

function support(block) {
  return block?.boundingBox === "block" && !unstable.test(block.name) &&
    !block.getProperties?.().waterlogged &&
    (!block.shapes || block.shapes.some(([x, y, z, a, b, c]) =>
      x === 0 && y === 0 && z === 0 && a === 1 && b === 1 && c === 1));
}

export function floorOf(build, pos) {
  return build.id === "shelter" && pos.y === build.y - 1 &&
    Math.abs(pos.x - build.x) <= 2 && pos.z >= build.z - 2 && pos.z <= build.z + 2;
}

// Include the approach to the doorway. One-block dips are fillable only
// above a solid, dry foundation. Never bridge a ravine or cover a liquid.
export function foundation(bot, center) {
  const origin = asVec(center);
  const holes = [];
  for (let z = -2; z <= 2; z++) {
    for (let x = -2; x <= 2; x++) {
      const pos = origin.offset(x, -1, z);
      const floor = bot.blockAt(pos);
      if (!floor) return { unknown: true };
      if (support(floor)) continue;
      if (holes.length >= 8 || !["air", "cave_air"].includes(floor.name)) return { unsafe: true };
      const below = bot.blockAt(pos.offset(0, -1, 0));
      if (!below) return { unknown: true };
      if (!support(below)) return { unsafe: true };
      holes.push({ x: pos.x, y: pos.y, z: pos.z, name: null, foundation: true });
    }
  }
  return { holes };
}

export function hasFloor(bot, shelter) {
  return foundation(bot, shelter).holes?.length === 0;
}
