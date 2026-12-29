import { findNearbyHostiles, isNight } from "../minecraft/survival.js";
import { visibleFace } from "../minecraft/steps.js";
import { samePoint } from "./memory.js";
import { isBlocked, complete } from "./objectives.js";
import { DIAMOND, plan, travel } from "./resources.js";
import { mineFront, mineEntrance, cutMine } from "./prospect.js";
import { hasRecoveryKit } from "./storage.js";

const MAX_DESCENT = 128;
const GALLERY = 16;
const LEG = 14;
const equipment = ["head", "torso", "legs", "feet"];

function protectedMiner(inv) {
  return equipment.every(slot => {
    const item = inv.equipment[slot];
    return item && /^(iron|diamond|netherite)_/.test(item.name) && item.uses > 16;
  }) && (inv.equipment["off-hand"]?.name === "totem_of_undying" ||
    (inv.equipment["off-hand"]?.name === "shield" && inv.equipment["off-hand"].uses > 16));
}

function picks(inv) {
  const available = inv.tools.filter(t => /^(stone|iron|diamond|netherite)_pickaxe$/.test(t.name));
  return {
    count: available.length,
    uses: available.reduce((total, item) => total + item.uses, 0),
    metal: available.some(t => t.name !== "stone_pickaxe" && t.uses >= 24)
  };
}

function limit(mine) {
  return Math.min(MAX_DESCENT, mine.entrance.y - mine.targetY) + GALLERY;
}

// Follow short segments of the actual route. A pathfinder should not have
// to solve a 120-block vertical journey in a single search.
function follow(ctx, mine, forward) {
  const { bot, area } = ctx;
  const route = [mine.entrance, ...mine.route];
  const pos = bot.entity.position;
  let nearest = 0;
  let distance = Infinity;
  for (const [i, step] of route.entries()) {
    const d = pos.distanceTo({ x: step.x + 0.5, y: step.y, z: step.z + 0.5 });
    if (d < distance) {
      nearest = i;
      distance = d;
    }
  }
  if (!forward && nearest === 0) return travel("Bring the expedition supplies home", ctx.home, 2);
  // A timed-out long path may still have several safe intermediate landings.
  const delta = forward ? 1 : -1;
  for (let len = Math.min(LEG, forward ? route.length - 1 - nearest : nearest); len >= 0; len--) {
    const next = route[nearest + delta * len];
    if (isBlocked(area, next) || samePoint(pos.floored(), next)) continue;
    return travel(forward ? "Follow the marked descent" : "Climb the marked stairs", next, 0);
  }
  return plan("Wait for the mine route to clear", { type: "wait", ms: 1000 });
}

function retreat(ctx, mine, reason) {
  mine.status = "returning";
  mine.reason = reason;
  if (!ctx.shop.nearHome) return follow(ctx, mine, false);
  if (reason === "diamonds" && ctx.shop.count("diamond") >= 3) {
    complete(ctx.area, "deep_mine", "Return with diamonds");
    mine.status = "finished";
  } else if (reason === "limit" || reason === "unsafe") {
    mine.status = reason === "limit" ? "exhausted" : "blocked";
    delete mine.next;
  } else {
    mine.status = "preparing";
    mine.retryAt = Date.now() + 30000;
  }
  return null;
}

export function continueExpedition(ctx) {
  const { bot, area, inv, shop, state } = ctx;
  const mine = area.mine;
  if (mine?.purpose !== "diamond" || !["digging", "approach", "returning"].includes(mine.status)) return null;
  if (mine.status === "returning") return retreat(ctx, mine, mine.reason);
  const front = mineFront(bot, mine);
  if (shop.count("diamond") >= 3) return retreat(ctx, mine, "diamonds");
  if (ctx.cave || !state.deepMining || (area.stock && !area.stock.completedAt && area.stock.item !== "diamond")) {
    return retreat(ctx, mine, "interrupted");
  }
  if (bot.health < 16 || bot.food < 12 || inv.food < 3 || inv.free < 4 || shop.count("torch") < 3 ||
      !picks(inv).metal || !protectedMiner(inv) || findNearbyHostiles(bot, 10).length) {
    return retreat(ctx, mine, "resupply");
  }
  if (isBlocked(area, front)) return retreat(ctx, mine, "unsafe");
  if (!samePoint(bot.entity.position.floored(), front)) return follow(ctx, mine, true);
  mine.status = "digging";
  // A vein must have an exposed face and stay within reach of our tunnel.
  // Don't chase it down a hole or remove the stairs supporting the route.
  const visible = ctx.survey.mine(DIAMOND, 5, b => b.position.y >= front.y - 1 &&
    b.position.y <= front.y + 2 && (!bot.world?.raycast || visibleFace(bot, b.position)));
  if (visible?.actions[0].type === "mine_block") return visible;
  if (mine.route.length >= limit(mine)) return retreat(ctx, mine, "limit");
  return cutMine(ctx, mine) ?? retreat(ctx, mine, "unsafe");
}

export function prepareExpedition(ctx) {
  const { bot, area, inv, shop, state } = ctx;
  if (!state.deepMining || ctx.cave || !["overworld", "minecraft:overworld"].includes(bot.game.dimension) ||
      !shop.ironPick || shop.has(["diamond_pickaxe", "netherite_pickaxe"]) || shop.count("diamond") >= 3 ||
      !shop.chest || !shop.table || !shop.furnace || !protectedMiner(inv) || !hasRecoveryKit(area) ||
      !area.structures.some(s => s.id === "shelter" && s.status === "complete" && s.gate) ||
      Object.keys(area.sectors ?? {}).length < 16 || (area.stock && !area.stock.completedAt && area.stock.item !== "diamond") ||
      bot.health < 18 || bot.food < 16 || inv.free < 8 || isNight(bot) ||
      findNearbyHostiles(bot, 14).length || Date.now() < (area.nextMineCheck ?? 0)) return null;
  let mine = area.mine;
  if (mine?.status === "blocked" || (mine?.purpose === "diamond" &&
      (mine.status !== "preparing" || mine.retryAt > Date.now()))) return null;
  if (!shop.nearHome) return travel("Prepare for a diamond expedition", ctx.home, 3);
  if (!mine) mine = mineEntrance(ctx, -52);
  if (!mine) {
    area.nextMineCheck = Date.now() + 180000;
    return null;
  }
  if (mine.purpose !== "diamond") {
    // Continue an existing safe iron staircase instead of opening another.
    const targetY = Math.max(-52, bot.game.minY + 12, mine.entrance.y - MAX_DESCENT);
    if (!Number.isInteger(targetY) || targetY >= mine.entrance.y) return null;
    Object.assign(mine, { purpose: "diamond", targetY, status: "preparing" });
    area.mine = mine;
  }
  const remaining = limit(mine) - mine.route.length;
  const tool = picks(inv);
  if (!tool.metal) return shop.make("iron_pickaxe");
  if (tool.count < 2 || tool.uses < Math.min(320, remaining * 3 + 32)) {
    return shop.make("stone_pickaxe", { useStored: false });
  }
  if (inv.food < 8) {
    const food = shop.food(8 - inv.food, false);
    if (!food) mine.retryAt = Date.now() + 120000;
    return food;
  }
  const needed = Math.ceil(remaining / 6) + 4 - shop.count("torch");
  if (needed > 0) return shop.make("torch", { useStored: false, needed });
  mine.status = "approach";
  mine.trips = (mine.trips ?? 0) + 1;
  delete mine.reason;
  return continueExpedition(ctx);
}
