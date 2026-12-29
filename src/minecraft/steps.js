import { setTimeout as delay } from "node:timers/promises";
import pathfinder from "mineflayer-pathfinder";
import { Vec3 } from "vec3";

export const { goals } = pathfinder;

export function failure(reasonCode, message) {
  return Object.assign(new Error(message), { reasonCode });
}

export function asVec({ x, y, z }) {
  if (![x, y, z].every(Number.isFinite)) throw failure("INVALID_INPUT", "Invalid position");
  return new Vec3(x, y, z);
}

export function stopControls(bot) {
  bot.pathfinder?.setGoal(null);
  bot.clearControlStates?.();
  if (bot.targetDigBlock) bot.stopDigging();
  if (bot.usingHeldItem) bot.deactivateItem();
  if (bot.currentWindow) {
    if (bot.currentWindow.close) bot.currentWindow.close();
    else bot.closeWindow(bot.currentWindow);
  }
}

// One action has a single deadline across navigation, interactions and confirmation.
// Mineflayer operations aren't all cancellable. Never start the next step on a stale signal.
export async function withinAction(bot, parent, timeoutMs, run) {
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(failure("TIMEOUT", "Action deadline exceeded")), timeoutMs);
  const signal = parent ? AbortSignal.any([parent, deadline.signal]) : deadline.signal;
  let rejectAbort;
  const cancelled = new Promise((_, reject) => { rejectAbort = reject; });
  function onAbort() {
    rejectAbort(signal.reason);
    stopControls(bot);
  }
  try {
    signal.throwIfAborted();
    signal.addEventListener("abort", onAbort, { once: true });
    const steps = {
      signal,
      async do(operation) {
        signal.throwIfAborted();
        const result = await operation();
        // A server can answer an open-container request after an interrupt.
        // Close only that exact late window, never a subsequent interaction.
        if (signal.aborted && result && result === bot.currentWindow && result.close) result.close();
        signal.throwIfAborted();
        return result;
      },
      sleep: ms => delay(ms, undefined, { signal }),
      async until(test, ms = 1500) {
        const end = Date.now() + ms;
        while (!test()) {
          if (Date.now() >= end) return false;
          await steps.sleep(75);
        }
        return true;
      },
      move: (goal, ms = 20000) => moveToGoal(bot, goal, ms, signal),
      // Grass, crops and open gates have no full collision shape. Use
      // actual eye distance and line of sight before asking for a move.
      approachCell(pos, radius = 2) {
        return steps.align(new goals.GoalNear(pos.x, pos.y, pos.z, radius), () => {
          const eye = bot.entity.position.offset(0, bot.entity.eyeHeight ?? 1.62, 0);
          const ray = pos.offset(0.5, 0.5, 0.5).minus(eye);
          if (ray.norm() > 3.9) return false;
          const hit = bot.world.raycast(eye, ray.normalize(), ray.norm());
          return !hit || hit.position.equals(pos);
        }, 12000);
      },
      async align(goal, check, ms = 16000) {
        // Pathfinder tests the center of a grid cell. Actual arrival can be
        // offset enough to miss a face, so try a different cell if necessary.
        const end = Date.now() + ms;
        const excluded = [];
        for (let attempt = 0; attempt < 3; attempt++) {
          const hit = check();
          if (hit) return hit;
          const feet = bot.entity.position.floored();
          excluded.push(feet, feet.offset(0, 1, 0));
          const approach = new goals.GoalCompositeAll([
            goal,
            ...excluded.map(p => new goals.GoalInvert(new goals.GoalBlock(p.x, p.y, p.z)))
          ]);
          await steps.move(approach, Math.max(1, end - Date.now()));
        }
        const result = check();
        if (!result) throw failure("NO_PATH", "No clear interaction angle");
        return result;
      },
      async approach(block, ms = 16000) {
        const goal = new goals.GoalLookAtBlock(block.position, bot.world, { reach: 4.25 });
        const hit = await steps.align(goal, () => visibleFace(bot, block.position), ms);
        if (bot.blockAt(block.position)?.type !== block.type) {
          throw failure("BLOCK_NOT_FOUND", "Target changed while approaching");
        }
        return hit;
      }
    };
    return await Promise.race([cancelled, run(steps)]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", onAbort);
  }
}

function moveToGoal(bot, goal, timeoutMs, signal) {
  signal.throwIfAborted();
  if (goal.isEnd(bot.entity.position.floored())) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const onGoal = reached => {
      if (reached === goal) finish();
    };
    const onPath = result => {
      if (result.status === "noPath") finish(failure("NO_PATH", "No path to target"));
      if (result.status === "timeout") finish(failure("TIMEOUT", "Path search timed out"));
    };
    const onAbort = () => finish(signal.reason);
    const timer = setTimeout(() => finish(failure("TIMEOUT", "Movement timed out")), timeoutMs);
    function finish(error) {
      clearTimeout(timer);
      bot.off("goal_reached", onGoal);
      bot.off("path_update", onPath);
      signal.removeEventListener("abort", onAbort);
      if (error) {
        bot.pathfinder.setGoal(null);
        reject(error);
      } else {
        resolve();
      }
    }
    bot.on("goal_reached", onGoal);
    bot.on("path_update", onPath);
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      bot.pathfinder.setGoal(goal);
    } catch (error) {
      finish(error);
    }
  });
}

const FACES = [
  new Vec3(0, -1, 0), new Vec3(0, 1, 0), new Vec3(0, 0, -1),
  new Vec3(0, 0, 1), new Vec3(-1, 0, 0), new Vec3(1, 0, 0)
];

export function visibleFace(bot, position) {
  const head = bot.entity.position.offset(0, bot.entity.eyeHeight ?? 1.62, 0);
  const center = position.offset(0.5, 0.5, 0.5);
  if (center.distanceTo(head) > 4.8) return null;
  for (const face of FACES) {
    const target = center.plus(face.scaled(0.5));
    if (target.minus(head).dot(face) >= 0) continue;
    const hit = bot.world.raycast(head, target.minus(head).normalize(), 4.5);
    if (hit?.position.equals(position)) return FACES[hit.face];
  }
  return null;
}
