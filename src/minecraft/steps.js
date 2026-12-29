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
  if (bot.currentWindow) bot.closeWindow(bot.currentWindow);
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
      async approach(block, ms = 16000) {
        const goal = new goals.GoalLookAtBlock(block.position, bot.world, { reach: 4.25 });
        await steps.move(goal, ms);
        if (bot.blockAt(block.position)?.type !== block.type) {
          throw failure("BLOCK_NOT_FOUND", "Target changed while approaching");
        }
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
