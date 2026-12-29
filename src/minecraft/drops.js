import { goals } from "./steps.js";

const ITEM_ENTITIES = new Set(["item", "Item", "item_stack"]);

export function isDrop(entity) {
  return Boolean(entity?.position && entity.isValid !== false && ITEM_ENTITIES.has(entity.name));
}

export function droppedItem(entity) {
  if (!isDrop(entity)) return null;
  try {
    // Entity spawn and item metadata are separate packets. A partially
    // populated Prismarine entity can throw while decoding the empty slot.
    return entity.getDroppedItem?.() ?? null;
  } catch {
    return null;
  }
}

export function visibleDrops(bot) {
  return new Set(Object.values(bot.entities ?? {}).filter(isDrop));
}

export function findDrop(bot, pos, names, previous) {
  let nearest;
  let unknown;
  for (const entity of Object.values(bot.entities ?? {})) {
    if (!isDrop(entity)) continue;
    const distance = entity.position.distanceTo(pos);
    if (distance > 3) continue;
    const item = droppedItem(entity);
    if (item && names.includes(item.name)) {
      if (!nearest || distance < nearest.distance) nearest = { entity, distance };
    } else if (!item && previous && !previous.has(entity) && distance < 2) {
      // Only approach an unidentified drop if it just appeared at this dig.
      // Inventory growth still decides whether the action succeeded.
      if (!unknown || distance < unknown.distance) unknown = { entity, distance };
    }
  }
  return nearest?.entity ?? unknown?.entity;
}

export async function approachDrop(bot, drop, steps, collected) {
  const pos = drop.position.floored();
  const floor = bot.blockAt(pos.offset(0, -1, 0));
  const feet = bot.blockAt(pos);
  if (!floor || !feet || /lava|fire|magma|cactus|powder_snow/.test(floor.name + " " + feet.name)) return;
  const radius = floor.boundingBox === "block" && feet.boundingBox === "empty" ? 0 : 1;
  try {
    await steps.move(new goals.GoalNear(pos.x, pos.y, pos.z, radius), 5000);
  } catch (error) {
    // Items drift. A pickup within reach can succeed even when the exact
    // original tile becomes inaccessible before pathfinding finishes.
    if (steps.signal.aborted || !["NO_PATH", "TIMEOUT"].includes(error.reasonCode) ||
        !await steps.until(collected, 400)) throw error;
  }
}
