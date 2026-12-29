import { point, samePoint } from "./memory.js";

function archive(area, status) {
  if (!area.current) return;
  area.history.unshift({ ...area.current, endedAt: Date.now(), status });
  area.history.splice(30);
  area.current = null;
}

export function complete(area, id, label) {
  if (area.current?.id === id) archive(area, "done");
  area.milestones[id] ??= { label, at: Date.now() };
}

export function pursue(area, id, label, why, plan) {
  if (area.current?.id !== id) {
    archive(area, "changed");
    area.current = { id, label, why, startedAt: Date.now(), steps: 0, failures: 0 };
  }
  area.current.next = plan.summary;
  return { ...plan, objective: id };
}

export function isBlocked(area, position) {
  return area.blocked.some(p => p.until > Date.now() && samePoint(p, position));
}

export function recordResults(area, plan, results) {
  const objective = area.current?.id === plan.objective ? area.current : null;
  for (const [index, result] of results.entries()) {
    if (result.reasonCode === "CANCELLED") continue;
    const action = plan.actions[index];
    if (objective) {
      objective.lastResult = result.reasonCode;
      if (result.ok) objective.steps++;
      else objective.failures++;
    }
    if (action.type === "place_block" && action.block === "torch") area.lastLightAt = Date.now();
    const position = action.position ?? (["move_to", "survey"].includes(action.type) ? action : null);
    if (!result.ok && position && ["NO_PATH", "TIMEOUT", "CANNOT_DIG", "BLOCK_NOT_FOUND",
      "NO_DROP", "PLACEMENT_FAILED", "DANGER_ABORT", "TRANSFER_FAILED"].includes(result.reasonCode)) {
      area.blocked = area.blocked.filter(p => p.until > Date.now() && !samePoint(p, position));
      area.blocked.unshift({ ...point(position), reason: result.reasonCode, until: Date.now() + 90000 });
      area.blocked.splice(64);
    }
  }
}

export function describeObjective(area) {
  const goal = area.current;
  if (!goal) return "Choosing a project from current supplies and terrain.";
  return `${goal.label}. ${goal.why} Next: ${goal.next}. ${goal.steps} steps, ${goal.failures} failures.`;
}
