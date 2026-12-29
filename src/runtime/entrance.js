import { asVec } from "../minecraft/steps.js";
import { isAir } from "../minecraft/placement.js";
import { point } from "./memory.js";
import { complete, isBlocked } from "./objectives.js";
import { plan, travel, WOODS } from "./resources.js";

export function entranceOf(shelter) {
  return { x: shelter.x, y: shelter.y, z: shelter.z + 1 };
}

export function insideShelter(bot, shelter) {
  const pos = bot.entity.position.floored();
  return pos.y === shelter.y && Math.abs(pos.x - shelter.x) <= 1 &&
    [shelter.z - 1, shelter.z].includes(pos.z);
}

// Gate ownership comes from a confirmed placement. Never toggle a gate
// someone else installed, even if it is in the intended doorway.
export function operateGate(ctx, shelter, open) {
  const gate = shelter?.gate;
  if (!gate) return null;
  const block = ctx.bot.blockAt(asVec(gate));
  if (!block) return null;
  if (block.name !== gate.name) {
    delete shelter.gate;
    return null;
  }
  gate.open = block.getProperties().open;
  if (gate.open === open || isBlocked(ctx.area, gate)) return null;
  return plan(open ? "Open the shelter gate" : "Close the shelter gate",
    { type: "toggle_gate", position: point(gate), block: gate.name, open });
}

export function installGate(ctx, shelter) {
  const { bot, shop, area } = ctx;
  if (shelter.gate) {
    complete(area, "gate", "Fit a shelter gate");
    return null;
  }
  const pos = entranceOf(shelter);
  const target = asVec(pos);
  if (!isAir(bot.blockAt(target)) || !isAir(bot.blockAt(target.offset(0, 1, 0))) ||
      isBlocked(area, pos)) return null;
  const woods = WOODS.filter(w => bot.registry.itemsByName[w.plank.replace(/planks$/, "fence_gate")]);
  const gate = woods.map(w => w.plank.replace(/planks$/, "fence_gate")).find(name => shop.count(name));
  if (!gate) {
    if (shop.count("stick") < 4) return shop.make("stick");
    const wood = woods.find(w => shop.count(w.plank) >= 2);
    return wood ? shop.craft(wood.plank.replace(/planks$/, "fence_gate")) : shop.planks(2);
  }
  // Facing the doorway from the middle cell aligns the gate with the wall.
  if (!bot.entity.position.floored().equals(asVec(shelter))) return travel("Enter the shelter", shelter, 0);
  return plan("Fit a gate from inside", { type: "place_block", block: gate, position: pos, shelterGate: true });
}
