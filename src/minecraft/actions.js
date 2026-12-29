import { tendCrop } from "./farming.js";
import { fitBed, shear, sleepInBed } from "./bed.js";
import { approachDrop, droppedItem } from "./drops.js";
import { normalizeWaypointName } from "../runtime/waypoints.js";
import { dimensionOf, samePoint } from "../runtime/memory.js";
import { burning, findNearbyHostiles, findBestFoodItem, shallowWater } from "./survival.js";
import { disposable, itemCounts, freeSlots, remainingUses, worn } from "./inventory.js";
import { failure, goals, stopControls, withinAction, asVec } from "./steps.js";
import { mineBlock } from "./mining.js";
import { placeBlock } from "./placement.js";
import { craftItem, useChest, useFurnace } from "./workshop.js";

export { findNearbyHostiles };
export const ACTION_REASON = Object.freeze(Object.fromEntries([
  "OK", "UNKNOWN_ACTION", "INVALID_INPUT", "INVENTORY_FULL", "UNKNOWN_BLOCK",
  "BLOCK_NOT_FOUND", "CANNOT_DIG", "NO_TOOL", "NO_DROP", "NO_TARGET", "NO_PLAYER",
  "UNKNOWN_ITEM", "NO_RECIPE", "NO_FOOD", "NO_PATH", "TIMEOUT", "DANGER_ABORT",
  "WAYPOINT_NOT_FOUND", "DIMENSION_MISMATCH", "POSITION_UNAVAILABLE", "PLACEMENT_FAILED",
  "TRANSFER_FAILED", "CANCELLED", "UNKNOWN_ERROR"
].map(code => [code, code])));

function classify(error) {
  if (Object.hasOwn(ACTION_REASON, error?.reasonCode)) return error.reasonCode;
  if (error?.name === "AbortError") return "CANCELLED";
  const message = String(error?.message);
  if (/timeout|timed out/i.test(message)) return "TIMEOUT";
  if (/no path/i.test(message)) return "NO_PATH";
  if (/recipe|ingredient/i.test(message)) return "NO_RECIPE";
  if (/inventory is full/i.test(message)) return "INVENTORY_FULL";
  if (/dig|block not in view/i.test(message)) return "CANNOT_DIG";
  if (/place/i.test(message)) return "PLACEMENT_FAILED";
  return "UNKNOWN_ERROR";
}

export async function executeActions(bot, actions, context) {
  const results = [];
  for (const action of actions) {
    const type = action?.type ?? "unknown";
    const started = Date.now();
    const limit = Math.min(90000, (action?.timeoutMs ?? 30000) + 15000);
    try {
      await withinAction(bot, context.signal, limit, steps => runAction(bot, action, context, steps));
      results.push({ type, ok: true, reasonCode: "OK", durationMs: Date.now() - started });
    } catch (error) {
      const reasonCode = classify(error);
      const message = String(error?.message ?? error).slice(0, 200);
      console.warn(`[action:${type}] ${reasonCode} ${message}`);
      const interrupted = reasonCode === "DANGER_ABORT" && context.signal?.aborted;
      results.push({ type, ok: false, reasonCode, error: message, durationMs: Date.now() - started,
        ...(interrupted ? { interrupted: true } : {}) });
    }
    const result = results.at(-1);
    context.afterAction?.(action, result);
    if (!result.ok || type === "stop") break; // Never mark a waypoint after a failed move.
  }
  return results;
}

export function cleanChatText(text) {
  return String(text ?? "").replace(/[\p{Cc}§]/gu, " ").trim();
}

export async function safeChat(bot, state, cooldownMs, rawMessage) {
  const message = cleanChatText(rawMessage);
  if (!message || message.startsWith("/")) return;
  const now = Date.now();
  if (state.lastChatAt > 0 && now - state.lastChatAt < cooldownMs) return;
  bot.chat(message.slice(0, bot.supportFeature?.("lessCharsInChat") ? 100 : 180));
  state.lastChatAt = now;
}

export function hasEdibleFood(bot) {
  return Boolean(findBestFoodItem(bot));
}

async function runAction(bot, action, context, steps) {
  const area = context.state?.area;
  switch (action?.type) {
    case "chat":
      return safeChat(bot, context.state, context.config.chatCooldownMs, action.message);
    case "survey":
      return steps.move(new goals.GoalNearXZ(action.x, action.z, action.radius), action.timeoutMs);
    case "move_to": {
      const { x, y, z } = asVec(action);
      return steps.move(new goals.GoalNear(x, y, z, action.radius ?? 1), action.timeoutMs);
    }
    case "collect_drop": {
      const drop = bot.entities[action.entityId];
      const death = area.lastDeath;
      const tree = action.tree && area.grove?.find(p => samePoint(p, action.tree));
      const site = action.tree ? tree : death;
      if (!site || droppedItem(drop)?.name !== action.item ||
          drop.position.distanceTo(action.position) > 2 || drop.position.distanceTo(site) > (tree ? 4 : 6)) {
        throw failure("NO_TARGET", "Dropped item moved or disappeared");
      }
      const count = () => itemCounts(bot.inventory.items())[action.item] ?? 0;
      const before = count();
      await approachDrop(bot, drop, steps, () => count() > before);
      if (!await steps.until(() => count() > before)) throw failure("NO_DROP", "Item not picked up");
      if (tree) return;
      death.recovered ??= {};
      death.recovered[action.item] = (death.recovered[action.item] ?? 0) + count() - before;
      return;
    }
    case "plant":
    case "fertilize":
    case "harvest":
    case "gather_seeds":
      return tendCrop(bot, action, steps);
    case "mine_block":
      return mineBlock(bot, action, area, steps);
    case "attack_nearest": {
      const mob = findNearbyHostiles(bot, action.maxDistance)[0];
      if (!mob || mob.distance > 3 || ["creeper", "warden"].includes(mob.name)) {
        throw failure("NO_TARGET", "No safe hostile in melee range");
      }
      await steps.do(() => bot.lookAt(mob.entity.position.offset(0, 1, 0), true));
      bot.attack(mob.entity);
      return;
    }
    case "follow_player": {
      const target = bot.players[action.username]?.entity;
      if (!target) throw failure("NO_PLAYER", "Player not visible");
      bot.pathfinder.setGoal(new goals.GoalFollow(target, action.distance), true);
      try {
        await steps.sleep(action.durationMs);
      } finally {
        if (!steps.signal.aborted) bot.pathfinder.setGoal(null);
      }
      return;
    }
    case "craft_item":
      return craftItem(bot, action, area, steps);
    case "shear":
      return shear(bot, action, steps);
    case "fit_bed":
      return fitBed(bot, action, area, steps);
    case "sleep":
      return sleepInBed(bot, action, area, steps);
    case "place_block":
      return placeBlock(bot, action, area, steps);
    case "toggle_gate": {
      const pos = asVec(action.position);
      if (!area.structures.some(s => samePoint(s.gate, pos) && s.gate.name === action.block)) {
        throw failure("DANGER_ABORT", "Unknown gate");
      }
      await steps.approachCell(pos, 1);
      const block = bot.blockAt(pos);
      if (block?.name !== action.block) throw failure("BLOCK_NOT_FOUND", "Missing gate");
      if (block.getProperties().open === action.open) return;
      await steps.do(() => bot.activateBlock(block));
      if (!await steps.until(() => bot.blockAt(pos)?.getProperties().open === action.open)) {
        throw failure("PLACEMENT_FAILED", "Gate did not move");
      }
      return;
    }
    case "inspect_chest":
    case "store_items":
    case "retrieve_items":
      return useChest(bot, action, area, steps);
    case "smelt":
      return useFurnace(bot, action, area, steps);
    case "equip_gear": {
      const item = bot.inventory.items().find(i => i.name === action.item &&
        (action.sourceSlot === undefined || action.sourceSlot === i.slot));
      if (!item) throw failure("UNKNOWN_ITEM", "Missing gear");
      await steps.do(() => bot.equip(item, action.slot));
      const equipped = worn(bot, action.slot);
      if (equipped?.name !== action.item || (action.uses != null && remainingUses(equipped) !== action.uses)) {
        throw failure("NO_TOOL", "Gear not equipped");
      }
      return;
    }
    case "drop_items":
      return clearOverflow(bot, action, steps);
    case "wait":
      return steps.sleep(action.ms);
    case "eat_food":
      return eatFood(bot, steps);
    case "surface":
      return surface(bot, action, steps);
    case "cool_off": {
      if (!burning(bot)) return;
      if (!shallowWater(bot, action.position)) throw failure("DANGER_ABORT", "Water is no longer safe");
      const { x, y, z } = action.position;
      await steps.move(new goals.GoalNear(x, y, z, 0), 4000);
      if (!await steps.until(() => !burning(bot) || bot.entity.isInWater, 700)) {
        throw failure("DANGER_ABORT", "Did not reach water");
      }
      return;
    }
    case "flee_hostiles":
      return fleeHostiles(bot, action, steps);
    case "guard":
      return guard(bot, steps);
    case "goto_waypoint":
    case "set_waypoint":
    case "delete_waypoint":
      return waypoint(bot, action, context, steps);
    case "stop":
      return stopControls(bot);
    default:
      throw failure("UNKNOWN_ACTION", "Unsupported action");
  }
}

async function eatFood(bot, steps) {
  const item = findBestFoodItem(bot);
  if (!item || bot.food >= 20) throw failure("NO_FOOD", "No safe food or hunger already full");
  const before = itemCounts(bot.inventory.items())[item.name];
  const food = bot.food;
  await steps.do(() => bot.equip(item, "hand"));
  await steps.do(() => bot.consume());
  if (!await steps.until(() => bot.food > food || (itemCounts(bot.inventory.items())[item.name] ?? 0) < before)) {
    throw failure("NO_DROP", "Food not consumed");
  }
}

async function surface(bot, action, steps) {
  bot.setControlState("jump", true);
  try {
    if (action.lava) {
      // Turn toward the nearest dry landing before swimming out.
      const origin = bot.entity.position.floored();
      const sites = [];
      for (let x = -5; x <= 5; x++) {
        for (let z = -5; z <= 5; z++) {
          const pos = origin.offset(x, 0, z);
          const base = bot.blockAt(pos);
          if (base?.boundingBox !== "block" || /magma|cactus|campfire/.test(base.name)) continue;
          if (!["air", "cave_air"].includes(bot.blockAt(pos.offset(0, 1, 0))?.name)) continue;
          if (!["air", "cave_air"].includes(bot.blockAt(pos.offset(0, 2, 0))?.name)) continue;
          sites.push(pos);
        }
      }
      sites.sort((a, b) => a.distanceTo(origin) - b.distanceTo(origin));
      if (sites.length) {
        await steps.do(() => bot.lookAt(sites[0].offset(0.5, 1.5, 0.5), true));
        bot.setControlState("forward", true);
      }
    }
    const escaped = await steps.until(() => action.lava ? !bot.entity.isInLava :
      !bot.entity.isInWater || bot.oxygenLevel > 15, 4500);
    if (!escaped) throw failure("DANGER_ABORT", "Still submerged");
  } finally {
    if (!steps.signal.aborted) bot.clearControlStates();
  }
}

async function fleeHostiles(bot, action, steps) {
  const threats = findNearbyHostiles(bot, action.maxDistance ?? 12);
  if (!threats.length) throw failure("NO_TARGET", "No threats");
  // Let pathfinding choose a navigable escape, even when threats flank Alex.
  const goal = new goals.GoalCompositeAll(threats.map(({ entity }) =>
    new goals.GoalInvert(new goals.GoalFollow(entity, action.fleeDistance ?? 10))
  ));
  await steps.move(goal, action.durationMs ?? 6000);
}

async function guard(bot, steps) {
  const threat = findNearbyHostiles(bot, 16)[0];
  if (!threat) throw failure("NO_TARGET", "Threat moved away");
  if (worn(bot, "off-hand")?.name !== "shield") throw failure("NO_TOOL", "No equipped shield");
  await steps.do(() => bot.lookAt(threat.entity.position.offset(0, 1, 0), true));
  bot.activateItem(true);
  try {
    // Let the shield raise, then reconsider escape. A shield buys time but
    // cannot guarantee that damage will be blocked.
    await steps.sleep(1500);
  } finally {
    if (!steps.signal.aborted && bot.usingHeldItem) bot.deactivateItem();
  }
}

async function waypoint(bot, action, context, steps) {
  const name = normalizeWaypointName(action.name);
  if (!name) throw failure("INVALID_INPUT", "Invalid waypoint name");
  const { waypoints } = context.state;
  const previous = waypoints[name];
  const dimension = dimensionOf(bot);
  if (action.type !== "set_waypoint" && !previous) throw failure("WAYPOINT_NOT_FOUND", "No waypoint " + name);
  if (action.type === "goto_waypoint") {
    if (previous.dimension !== dimension) throw failure("DIMENSION_MISMATCH", "Wrong dimension");
    const radius = action.radius ?? 2;
    const pos = asVec(previous);
    await steps.move(new goals.GoalNear(pos.x, pos.y, pos.z, radius), action.timeoutMs);
    if (!(bot.entity?.position?.distanceTo(pos) <= radius + 1.75)) throw failure("NO_PATH", "Waypoint not reached");
    return;
  }
  if (action.type === "delete_waypoint") {
    delete waypoints[name];
  } else {
    const pos = bot.entity?.position;
    if (!pos) throw failure("POSITION_UNAVAILABLE", "Position unavailable");
    const [x, y, z] = [pos.x, pos.y, pos.z].map(n => Math.round(n * 100) / 100);
    waypoints[name] = { x, y, z, dimension, updatedAt: new Date().toISOString() };
  }
  try {
    await context.persistWaypoints(waypoints);
  } catch (error) {
    if (previous) waypoints[name] = previous;
    else delete waypoints[name];
    throw error;
  }
}

async function clearOverflow(bot, action, steps) {
  // Only discard whole surplus stacks. Partial drops don't free a slot.
  const counts = itemCounts(bot.inventory.items());
  const before = freeSlots(bot);
  for (const item of bot.inventory.items().sort((a, b) => a.count - b.count)) {
    if (freeSlots(bot) >= (action.minFreeSlots ?? 4)) return;
    if (!disposable(item, counts)) continue;
    await steps.do(() => bot.tossStack(item));
    counts[item.name] -= item.count;
  }
  if (freeSlots(bot) <= before) throw failure("INVENTORY_FULL", "No disposable stacks");
}
