import { asVec } from "../minecraft/steps.js";
import { isDrop, droppedItem } from "../minecraft/drops.js";
import { findNearbyHostiles, isNight } from "../minecraft/survival.js";
import { point } from "./memory.js";
import { complete, isBlocked } from "./objectives.js";
import { carriedItems } from "./ledger.js";
import { plan, travel } from "./resources.js";

function safeLanding(bot, site) {
  const pos = asVec(point(site));
  for (const [x, z] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) {
    for (let y = -1; y <= 1; y++) {
      const block = bot.blockAt(pos.offset(x, y, z));
      if (!block || /lava|fire|magma|cactus|powder_snow|wither_rose|berry_bush|bubble_column/.test(block.name)) return false;
      if (!x && !z && (y === -1 ? block.boundingBox !== "block" : block.name === "water")) return false;
    }
  }
  return true;
}

export function recover(ctx) {
  const { area, bot, inv } = ctx;
  const death = area.lastDeath;
  if (!death?.carried || death.done || Date.now() - death.at > 240000) return null;
  // Servers may keep the inventory on respawn. Also account for items
  // picked up while walking back and armor already put on again.
  const carried = carriedItems(inv);
  const missing = new Set(Object.keys(death.carried).filter(name =>
    death.carried[name] > Math.max(carried[name] ?? 0, death.recovered?.[name] ?? 0)));
  if (!missing.size) {
    death.done = true;
    if (area.current?.id === "recover") complete(area, "recover", "Replace lost supplies");
    return null;
  }
  if (bot.health < 18 || bot.food < 14 || isNight(bot) || !inv.free || isBlocked(area, death)) return null;
  const distance = bot.entity.position.distanceTo(death);
  if (distance > 64 || findNearbyHostiles(bot, 80).some(t =>
    t.distance < 16 || t.entity.position.distanceTo(death) < 16)) return null;
  if (!safeLanding(bot, death)) return null;
  if (distance > 4) {
    if (death.attempts >= 2) return null;
    const next = travel("Approach the last death site", death, 3);
    next.actions[0].recovery = true;
    return next;
  }
  const drops = Object.values(bot.entities).filter(e => isDrop(e) && e.position.distanceTo(death) < 6);
  for (const drop of drops) {
    const item = droppedItem(drop);
    const pos = point(drop.position);
    if (!item || !missing.has(item.name) || isBlocked(area, pos) || !safeLanding(bot, pos)) continue;
    return plan("Recover dropped " + item.name, {
      type: "collect_drop", item: item.name, entityId: drop.id, position: pos, timeoutMs: 6000
    });
  }
  if (!drops.length) death.done = true;
  return null;
}
