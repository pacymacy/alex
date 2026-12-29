import { asVec } from "../minecraft/steps.js";
import { isAir } from "../minecraft/placement.js";
import { point, samePoint } from "./memory.js";
import { complete, isBlocked } from "./objectives.js";
import { excavation, plan, travel, tunnelStep } from "./resources.js";

const DIR = [[1, 0], [0, 1], [-1, 0], [0, -1]];
export const BRANCHES = ["mine_branch_alpha", "mine_branch_beta"];
const STATIONS = ["crafting_table", "chest", "furnace"];

function route(entrance, direction) {
  return { entrance: point(entrance), direction, route: [], lights: [], status: "approach" };
}

function arrive(pos, path) {
  if (samePoint(pos, path.next)) {
    path.route.push(path.next);
    delete path.next;
  }
  return path.route.at(-1) ?? path.entrance;
}

export function updateCave(ctx) {
  const path = ctx.area.cave;
  if (!path) return;
  const pos = ctx.bot.entity.position.floored();
  const front = arrive(pos, path);
  if (front.y <= path.targetY) path.status = "complete";
  for (const line of Object.values(path.branches)) arrive(pos, line);
}

// Each flight turns before it takes the miner too far from the surface exit.
export function descend(ctx) {
  const { bot, area, home, depth } = ctx;
  const path = area.cave ??= { ...route(home, 0), targetY: depth, branches: {} };
  const front = arrive(bot.entity.position.floored(), path);
  if (isBlocked(area, front) || path.retryAt > Date.now()) return null;
  if (!samePoint(front, bot.entity.position.floored())) return travel("Reach the access stair", front, 0);
  if (front.y <= path.targetY) return null;
  if (!path.next) {
    if (path.route.length && path.route.length % 8 === 0) path.direction = (path.direction + 1) % 4;
    for (let turn = 0; turn < 4; turn++) {
      const direction = (path.direction + turn) % 4;
      const [x, z] = DIR[direction];
      const dest = asVec(front).offset(x, -1, z);
      if (excavation(bot, area, dest, 3).blocked) continue;
      path.next = point(dest);
      path.direction = direction;
      break;
    }
  }
  const step = path.next && tunnelStep(bot, area, path.targetY, path.next);
  if (step) {
    path.status = "descending";
    return step;
  }
  path.status = "blocked";
  delete path.next;
  path.retryAt = Date.now() + 90000;
  return travel("Return to the surface exit", home, 1);
}

function layout(core, direction) {
  const [dx, dz] = DIR[direction];
  const cells = [];
  // Open the center aisle first, then the equipment wall and the light wall.
  // The supporting block of the previous stair lies behind the first row.
  for (const side of [0, -1, 1]) {
    for (const forward of [0, 1, 2]) {
      const p = asVec(point(core)).offset(dx * forward - dz * side, 0, dz * forward + dx * side);
      const name = side === -1 ? STATIONS[forward] : side === 1 && !forward ? "torch" : null;
      cells.push({ ...point(p), name });
    }
  }
  return { cells, status: "digging" };
}

export function workshop(ctx) {
  const { bot, shop, area, core } = ctx;
  const path = area.cave;
  // Only excavate a workshop at the foot of a staircase Alex dug.
  if (path?.status !== "complete" || !samePoint(path.route.at(-1), point(core)) || !shop.hasPick) return null;
  const room = path.room ??= layout(core, path.direction);
  if (room.retryAt > Date.now()) return null;
  if (room.status !== "clear") {
    if (bot.entity.position.distanceTo(core) > 4) return travel("Reach the underground workshop", core, 1);
    const pending = [];
    for (const cell of room.cells) {
      const { blocked, next } = excavation(bot, area, asVec(cell));
      if (blocked) {
        room.status = "obstructed";
        room.retryAt = Date.now() + 90000;
        return null;
      }
      if (next) pending.push(next);
    }
    if (pending.length) {
      const next = pending[0];
      room.status = "digging";
      return plan("Clear room for the underground workshop", {
        type: "mine_block", block: next.name, position: point(next.position), timeoutMs: 12000
      });
    }
    room.status = "clear";
    complete(area, "chamber", "Excavate the workshop");
  }
  for (const [name, installed] of [
    ["crafting_table", shop.table], ["chest", shop.chest], ["furnace", shop.furnace]
  ]) {
    if (installed) continue;
    const cell = room.cells.find(c => c.name === name);
    if (isBlocked(area, cell) || !isAir(bot.blockAt(asVec(cell)))) continue;
    if (!shop.count(name)) return shop.make(name);
    return plan("Install underground " + name, { type: "place_block", block: name, position: point(cell) });
  }
  if (shop.table && shop.chest && shop.furnace) complete(area, "workshop", "Equip the underground workshop");
  const site = room.cells.find(c => c.name === "torch");
  if (shop.count("torch") && !isBlocked(area, site) && isAir(bot.blockAt(asVec(site)))) {
    return plan("Light the underground workshop", {
      type: "place_block", block: "torch", position: point(site), caveLight: "workshop"
    });
  }
  return null;
}

export function branch(ctx) {
  const { bot, state, area, core, shop } = ctx;
  if (!core) return null;
  const path = area.cave;
  for (const [index, name] of BRANCHES.entries()) {
    if (state.waypoints[name]) continue;
    // Previously established caves can have a natural open passage.
    if (!path?.room || path.room.status !== "clear") {
      const target = point({ x: core.x + (index ? 0 : 10), y: core.y, z: core.z + (index ? 10 : 0) });
      if (isBlocked(area, target)) continue;
      return { summary: "Survey " + name, actions: [
        ...travel("Reach branch", target, 2).actions, { type: "set_waypoint", name }
      ] };
    }
    const direction = (path.direction + index) % 4;
    const [dx, dz] = DIR[direction];
    const line = path.branches[name] ??= route(path.room.cells[1], direction);
    if (line.retryAt > Date.now()) continue;
    const front = arrive(bot.entity.position.floored(), line);
    if (isBlocked(area, front)) continue;
    if (!samePoint(front, bot.entity.position.floored())) return travel("Resume " + name, front, 0);
    const length = line.route.length;
    if (length >= 10) {
      line.status = "complete";
      return plan("Mark " + name, { type: "set_waypoint", name });
    }
    if (length === 4 || length === 9) {
      const site = line.route.at(-2);
      if (shop.count("torch") && isAir(bot.blockAt(asVec(site))) && !isBlocked(area, site)) {
        return plan("Light " + name, { type: "place_block", block: "torch", position: point(site), caveLight: name });
      }
    }
    line.next ??= point(asVec(front).offset(dx, 0, dz));
    const step = tunnelStep(bot, area, front.y, line.next);
    if (step) {
      line.status = "digging";
      step.summary = "Extend " + name + " · " + step.summary;
      return step;
    }
    line.status = "obstructed";
    line.retryAt = Date.now() + 180000;
  }
  return null;
}
