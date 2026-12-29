import { asVec } from "../minecraft/steps.js";
import { isAir, solid } from "../minecraft/placement.js";
import { findNearbyHostiles, isNight } from "../minecraft/survival.js";
import { isBlocked } from "./objectives.js";
import { point, samePoint } from "./memory.js";
import { plan, STONE, travel, tunnelStep } from "./resources.js";

const DIRECTIONS = [[1, 0], [0, 1], [-1, 0], [0, -1]];
const MAX_DESCENT = 8;
const MAX_LENGTH = 40;

function chooseEntrance(ctx) {
  const { bot, area, home } = ctx;
  const base = asVec(point(home));
  for (const distance of [5, 7, 9]) {
    for (const [direction, [dx, dz]] of DIRECTIONS.entries()) {
      for (const dy of [0, 1, -1]) {
        const pos = base.offset(dx * distance, dy, dz * distance);
        if (isBlocked(area, pos) || area.structures.some(s => pos.distanceTo(s) < 5)) continue;
        if (!isAir(bot.blockAt(pos)) || !isAir(bot.blockAt(pos.offset(0, 1, 0)))) continue;
        const floor = bot.blockAt(pos.offset(0, -1, 0));
        if (!solid(floor) || !["grass_block", "dirt", ...STONE].includes(floor.name)) continue;
        if (!solid(bot.blockAt(pos.offset(dx, -2, dz)))) continue;
        return { entrance: point(pos), direction, route: [], lights: [], status: "approach" };
      }
    }
  }
}

// Loose stone at the base of a shaft is often the floor of the next stair.
// Always cut a complete adjacent column and walk into it before going further.
// Once head and foot are both stone, advance horizontally instead of digging
// deeper. Keep the return path through interruptions and supply trips.
export function quarryStone(ctx) {
  const { bot, area, inv, cave } = ctx;
  if (cave || !String(bot.game.dimension).endsWith("overworld") || isNight(bot) ||
      bot.health < 12 || bot.food < 8 || inv.free < 2 || findNearbyHostiles(bot, 10).length) return null;
  if (!area.quarry) {
    if (Date.now() < (area.nextQuarryCheck ?? 0)) return null;
    area.quarry = chooseEntrance(ctx);
    if (!area.quarry) {
      area.nextQuarryCheck = Date.now() + 90000;
      return null;
    }
  }
  const q = area.quarry;
  if (["blocked", "finished"].includes(q.status)) return null;
  const pos = bot.entity.position.floored();
  if (q.next && samePoint(pos, q.next)) {
    q.route.push(q.next);
    delete q.next;
  }
  const front = q.route.at(-1) ?? q.entrance;
  if (isBlocked(area, front)) return null;
  if (!samePoint(pos, front)) return travel("Reach the stone quarry", front, 0);
  const length = q.route.length;
  if (length >= MAX_LENGTH) {
    q.status = "finished";
    return travel("Return from the stone quarry", ctx.home, 3);
  }
  if (length >= 2 && length % 6 === 2 && inv.items.torch > 1) {
    const tile = q.route.at(-2);
    if (isAir(bot.blockAt(asVec(tile))) && !isBlocked(area, tile)) {
      return plan("Light the stone quarry", {
        type: "place_block", block: "torch", position: point(tile), quarryLight: true
      });
    }
  }
  const [dx, dz] = DIRECTIONS[q.direction];
  if (!q.next) {
    if ([0, 1].every(y => STONE.includes(bot.blockAt(pos.offset(dx, y, dz))?.name))) q.level = pos.y;
    const descend = q.level === undefined;
    if (descend && (length >= MAX_DESCENT || pos.y <= bot.game.minY + 12)) {
      q.status = "blocked";
      return travel("Leave a deep soil layer", ctx.home, 3);
    }
    q.next = point(pos.offset(dx, descend ? -1 : 0, dz));
  }
  q.status = q.next.y < pos.y ? "descending" : "working";
  const cut = tunnelStep(bot, area, q.next.y, q.next);
  if (cut) {
    cut.summary = "Quarry · " + cut.summary;
    return cut;
  }
  q.status = "blocked";
  delete q.next;
  return travel("Leave an unsafe quarry face", ctx.home, 3);
}
