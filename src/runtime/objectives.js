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
  area.current.label = label;
  area.current.why = why;
  area.current.next = plan.summary;
  return { ...plan, objective: id };
}

export function isBlocked(area, position) {
  return area.blocked.some(p => p.until > Date.now() && samePoint(p, position));
}

function actionKey(action) {
  const pos = action.position ?? action;
  return [action.type, action.item ?? action.block ?? action.name, pos.x, pos.y, pos.z].join("|");
}

export function cooldown(area, plan) {
  const key = actionKey(plan.actions[0]);
  return area.retries?.find(r => r.key === key && r.retryAfter > Date.now());
}

// A sealed room can make every target in a scan unreachable. Limit the
// entire burst of path failures when Alex has not moved, even for fresh targets.
export function trackMovement(area, position, result) {
  if (!position || result.type === "wait") return;
  const last = area.stuck;
  const nearby = last && Math.hypot(position.x - last.x, position.y - last.y, position.z - last.z) <= 2;
  if (!["NO_PATH", "TIMEOUT"].includes(result.reasonCode)) {
    if (result.ok || !nearby) delete area.stuck;
    return;
  }
  const attempts = nearby ? last.attempts + 1 : 1;
  const delay = attempts < 3 ? 0 : Math.min(60000, 5000 * 2 ** (attempts - 3));
  area.stuck = { ...point(position), attempts, retryAt: Date.now() + delay };
}

export function recordResults(area, plan, results, source = "auto", botPosition) {
  const objective = area.current?.id === plan.objective ? area.current : null;
  for (const [index, result] of results.entries()) {
    const action = plan.actions[index];
    if (objective && (action.type !== "wait" || !result.ok)) {
      // The next decision may be hours away if the owner paused or is
      // stepping by hand. Keep the outcome separate from pending work.
      objective.lastStep = plan.summary;
      objective.lastResult = result.reasonCode;
      delete objective.next;
    }
    if (result.reasonCode === "CANCELLED") continue;
    if (source === "auto") trackMovement(area, botPosition, result);
    const stats = area.stats ??= { since: Date.now(), ok: 0, failed: 0, reasons: {}, actions: {} };
    // A threat can interrupt an opening gate after it has moved. The
    // emergency action may need that exact coordinate to shut it again.
    if (result.interrupted) {
      stats.safetyStops = (stats.safetyStops ?? 0) + 1;
      continue;
    }
    if (action.type === "wait" && result.ok) {
      // Holding a safe spot overnight should not inflate completed work.
      stats.waitMs = (stats.waitMs ?? 0) + (result.durationMs ?? action.ms ?? 0);
      continue;
    }
    stats[result.ok ? "ok" : "failed"]++;
    stats.actions[action.type] = (stats.actions[action.type] ?? 0) + 1;
    if (!result.ok) stats.reasons[result.reasonCode] = (stats.reasons[result.reasonCode] ?? 0) + 1;
    if (source === "auto") {
      const key = actionKey(action);
      const retries = area.retries ??= [];
      const previous = retries.find(r => r.key === key);
      area.retries = retries.filter(r => r.key !== key && r.retryAfter > Date.now() - 300000);
      if (!result.ok) {
        const attempts = (previous?.attempts ?? 0) + 1;
        const delay = attempts < 2 ? 0 : Math.min(120000, 5000 * 2 ** (attempts - 2));
        area.retries.unshift({ key, attempts, reason: result.reasonCode, retryAfter: Date.now() + delay });
        area.retries.splice(20);
      }
    }
    if (result.ok && action.type === "mine_block" && action.position) {
      area.resources = area.resources.filter(pos => !samePoint(pos, action.position));
    }
    if (action.recovery && area.lastDeath && samePoint(area.lastDeath, action)) area.lastDeath.attempts++;
    if (result.ok && action.shelterGate) {
      const shelter = area.structures.find(s => s.id === "shelter");
      if (shelter) shelter.gate = { ...point(action.position), name: action.block, open: false };
    }
    if (result.ok && action.type === "toggle_gate") {
      const shelter = area.structures.find(s => samePoint(s.gate, action.position));
      if (shelter) shelter.gate.open = action.open;
    }
    const tunnel = action.mineLight ? area.mine : action.quarryLight ? area.quarry :
      action.caveLight === "workshop" ? area.cave : area.cave?.branches[action.caveLight];
    if (result.ok && tunnel && !tunnel.lights.some(p => samePoint(p, action.position))) {
      tunnel.lights.push(point(action.position));
    }
    if (objective) {
      if (result.ok) objective.steps++;
      else objective.failures++;
    }
    if (result.ok && action.sapling) recordTree(area, action);
    if (result.ok && action.type === "fit_bed") complete(area, "bed", "Furnish the shelter");
    if (result.ok && action.type === "sleep") complete(area, "sleep", "Sleep through the night");
    if (result.ok && action.seekSeeds) {
      // Grass drops seeds infrequently. Give other projects a turn after
      // eight empty patches. A successful pickup resets this in tendGarden.
      const search = area.seedSearch ??= { attempts: 0 };
      if (++search.attempts >= 8) area.seedSearch = { attempts: 0, retryAt: Date.now() + 90000 };
    }
    if (result.ok && ["plant", "harvest"].includes(action.type) && action.crop !== "sweet_berry_bush") {
      area.garden ??= [];
      let plot = area.garden.find(p => samePoint(p, action.position));
      if (!plot && area.garden.length < 24) {
        plot = { ...point(action.position), crop: action.crop, harvests: 0 };
        area.garden.push(plot);
      }
      if (plot) {
        plot.status = action.type === "plant" ? "growing" : "empty";
        if (action.dry) plot.dry = true;
        plot.lastTended = Date.now();
        if (action.type === "harvest") plot.harvests++;
      }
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

function recordTree(area, action) {
  if (!action.sapling || !action.position) return;
  const grove = area.grove ??= [];
  let plot = grove.find(p => samePoint(p, action.position));
  if (action.type === "mine_block") {
    if (!plot) {
      if (grove.length >= 16) return;
      plot = { ...point(action.position), cycles: 0 };
      grove.push(plot);
    }
    Object.assign(plot, { log: action.block, sapling: action.sapling, cutAt: Date.now(), status: "cut" });
  } else if (action.type === "place_block" && plot) {
    plot.plantedAt = Date.now();
    plot.status = "growing";
    plot.cycles++;
    complete(area, "grove", "Replant a tree");
  }
}

export function describeObjective(area) {
  const goal = area.current;
  if (!goal) return "Choosing a project from current supplies and terrain.";
  const step = goal.next ? "Next · " + goal.next : goal.lastStep
    ? "Last · " + goal.lastStep + " (" + goal.lastResult + ")" : "Choosing a step";
  const steps = goal.steps + (goal.steps === 1 ? " step" : " steps");
  const failures = goal.failures + (goal.failures === 1 ? " failure" : " failures");
  return `${goal.label}. ${goal.why} ${step}. ${steps}, ${failures}.`;
}
