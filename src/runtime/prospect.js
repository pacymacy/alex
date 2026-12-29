import { asVec } from "../minecraft/steps.js";
import { isAir, solid } from "../minecraft/placement.js";
import { isNight, findNearbyHostiles } from "../minecraft/survival.js";
import { point, samePoint } from "./memory.js";
import { isBlocked, complete } from "./objectives.js";
import { plan, travel, tunnelStep } from "./resources.js";

const DIRECTIONS = [[1, 0], [0, 1], [-1, 0], [0, -1]];
const MAX_STEPS = 44;
const FLIGHT_LENGTH = 8;

export function mineEntrance(ctx, floorY = 16) {
  const { bot, area, home } = ctx;
  const base = asVec(point(home));
  for (const radius of [8, 10, 12]) {
    for (const [direction, [dx, dz]] of DIRECTIONS.entries()) {
      for (const dy of [0, 1, -1]) {
        const pos = base.offset(dx * radius, dy, dz * radius);
        if (isBlocked(area, pos) || area.structures.some(s => pos.distanceTo(s) < 6)) continue;
        if (area.quarry && pos.distanceTo(area.quarry.entrance) < 6) continue;
        if (!isAir(bot.blockAt(pos)) || !isAir(bot.blockAt(pos.offset(0, 1, 0)))) continue;
        const floor = bot.blockAt(pos.offset(0, -1, 0));
        if (!solid(floor) || !["stone", "grass_block", "dirt", "deepslate"].includes(floor.name)) continue;
        if (!solid(bot.blockAt(pos.offset(dx, -2, dz)))) continue;
        const targetY = Math.max(bot.game.minY + 12, floorY, pos.y - MAX_STEPS);
        if (!Number.isFinite(targetY) || pos.y - targetY < 3) continue;
        return { entrance: point(pos), targetY, direction, route: [], lights: [], status: "approach" };
      }
    }
  }
  return null;
}

function returnFromMine(ctx, mine, reason) {
  mine.status = reason;
  delete mine.next;
  return travel("Return by the marked staircase", ctx.home, 3);
}

// A small switchback mine is a fallback for starts without exposed iron.
// A step counts only when the bot stands in that cell. The route and its
// supporting blocks are reserved so opportunistic mining cannot cut off the exit.
export function prospect(ctx) {
  const { bot, area, inv, shop, cave, home } = ctx;
  if (cave || !String(bot.game.dimension).endsWith("overworld")) return null;
  let mine = area.mine;
  if (mine && (mine.purpose === "diamond" || ["finished", "blocked"].includes(mine.status))) return null;
  const pos = bot.entity.position.floored();
  const supplied = !isNight(bot) && bot.health >= 18 && bot.food >= 15 && inv.food >= 4 &&
    shop.stonePick && shop.count("torch") >= 8 && inv.free >= 4 && !findNearbyHostiles(bot, 12).length;
  if (mine && shop.ironPick) {
    complete(area, "prospect", "Reach iron tools after prospecting");
    mine.status = "finished";
    return null;
  }
  if (!supplied || shop.ironPick || shop.furnace?.batch || !shop.furnace || !shop.chest) {
    if (mine && mine.status === "digging" && pos.y < mine.entrance.y - 2) {
      return returnFromMine(ctx, mine, "resupply");
    }
    return null;
  }
  if (!mine) {
    if (Object.keys(area.sectors ?? {}).length < 8 || Date.now() < (area.nextMineCheck ?? 0)) return null;
    if (pos.distanceTo(home) > 8) return travel("Return to choose a mine entrance", home);
    mine = mineEntrance(ctx);
    if (!mine) {
      area.nextMineCheck = Date.now() + 180000;
      return null;
    }
    area.mine = mine;
  }
  const front = mineFront(bot, mine);
  if (isBlocked(area, front)) return null;
  if (!samePoint(pos, front)) {
    return travel(mine.route.length ? "Resume the staircase" : "Reach the mine entrance", front, 0);
  }
  mine.status = "digging";
  const length = mine.route.length;
  if (length >= MAX_STEPS || pos.y <= mine.targetY) {
    complete(area, "prospect", "Complete the prospecting staircase");
    return returnFromMine(ctx, mine, "finished");
  }
  return cutMine(ctx, mine) ?? returnFromMine(ctx, mine, "blocked");
}

export function mineFront(bot, mine) {
  if (mine.next && samePoint(bot.entity.position.floored(), mine.next)) {
    mine.route.push(mine.next);
    delete mine.next;
  }
  return mine.route.at(-1) ?? mine.entrance;
}

export function cutMine({ bot, area }, mine) {
  const pos = bot.entity.position.floored();
  const length = mine.route.length;
  if (length >= 2 && length % 6 === 2) {
    const site = asVec(mine.route.at(-2));
    if (isAir(bot.blockAt(site)) && !isBlocked(area, site)) {
      return plan("Mark the return route", {
        type: "place_block", block: "torch", position: point(site), mineLight: true
      });
    }
  }
  if (!mine.next) {
    const descent = Math.min(length, mine.entrance.y - mine.targetY);
    const facing = (mine.direction + Math.floor(descent / FLIGHT_LENGTH)) % 4;
    const [dx, dz] = DIRECTIONS[facing];
    mine.next = point(pos.offset(dx, pos.y > mine.targetY ? -1 : 0, dz));
  }
  // Restrict the cut to this one adjacent column. A liquid, falling block,
  // unsupported floor or failed path ends the trip without tunnelling around it.
  return tunnelStep(bot, area, mine.targetY, mine.next);
}
