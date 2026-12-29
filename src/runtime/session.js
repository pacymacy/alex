import pathfinder from "mineflayer-pathfinder";
import { executeActions, safeChat, cleanChatText, hasEdibleFood } from "../minecraft/actions.js";
import { emergency, survivalMovements } from "../minecraft/survival.js";
import { worn } from "../minecraft/inventory.js";
import { buildObservation } from "../minecraft/observe.js";
import { failure, stopControls } from "../minecraft/steps.js";
import { buildAutonomyPlan, listPersonalities } from "./autonomy.js";
import { handleCommand, personality } from "./commands.js";
import { recordSurvey } from "./resources.js";
import { complete, recordResults } from "./objectives.js";
import { inspectStructure } from "./builds.js";
import { updateStock } from "./stock.js";
import { supplyReport } from "./targets.js";
import { dimensionOf, recordDeath } from "./memory.js";

function report(error) {
  console.error("[alex]", error.message);
}

export function startSession(bot, config, planner, memory, controls) {
  const saved = memory.data.personality;
  const settings = config.autonomy.personality;
  const active = listPersonalities().includes(saved?.active) ? saved.active : settings.active;
  const state = {
    paused: false, busy: false, ready: false, goal: config.initialGoal,
    goalMode: config.autonomy.goalMode, autonomyEnabled: config.autonomy.enabled,
    sleepWhenAlone: config.autonomy.sleepWhenAlone,
    deepMining: config.autonomy.deepMining,
    tickCount: 0, lastChatAt: 0, chatLog: [], lastPlanSummary: "", lastResults: [],
    waypoints: memory.data.waypoints, safetyEnabled: true,
    personality: personality(config, active, saved?.allowHotSwap ?? settings.allowHotSwap),
    ...controls
  };
  let current;
  let closing = false;
  let lastFlee = 0;
  let lastPlannerAt = 0;
  let requestId = 0;
  let observationTimer;
  const runtime = { bot, config, planner, state, memory, interrupt, manual, tick };

  // Display the controls in effect at the last save without persisting
  // private model prompts or applying an old run's controls on startup.
  function updateActivity() {
    const activity = {
      paused: state.paused, mode: state.goalMode, autonomy: state.autonomyEnabled, safety: state.safetyEnabled
    };
    if (JSON.stringify(memory.data.activity) === JSON.stringify(activity)) return false;
    memory.data.activity = activity;
    return true;
  }

  function observe(action, result) {
    state.area = memory.observe(bot, action, result);
    // Archive a completed order after recordResults has counted the final
    // step. run() observes again immediately after finishing the action.
    if (!action) updateStock(state.area, memory.data.inventory.snapshot);
    state.area.targets = supplyReport(bot, state, memory.data.inventory.snapshot);
  }

  function observeChanges() {
    if (observationTimer || !state.ready || closing) return;
    observationTimer = setTimeout(() => {
      observationTimer = null;
      if (!state.ready || closing || state.busy || bot.currentWindow) return;
      observe();
      memory.save().catch(report);
    }, 350);
  }
  // Keep the journal accurate while paused, including gifts and equipment
  // changes. During actions, run() saves after the container has closed.
  bot.once("spawn", () => {
    if (!closing) bot.inventory.on("updateSlot", observeChanges);
  });
  bot.on("heldItemChanged", observeChanges);
  let previousHealth;
  function onHealth() {
    if (state.ready && state.safetyEnabled && current?.source === "tick" && bot.health > 0 &&
        bot.health <= 12 && bot.health < previousHealth && !bot.usingHeldItem) {
      interrupt("DANGER_ABORT");
    }
    previousHealth = bot.health;
    observeChanges();
  }
  bot.on("health", onHealth);

  function interrupt(reasonCode = "CANCELLED") {
    requestId++;
    current?.controller.abort(failure(reasonCode, reasonCode === "DANGER_ABORT" ? "Immediate threat" : "Interrupted"));
    stopControls(bot);
  }

  async function run(source, task) {
    if (!state.ready || state.busy || closing) return;
    state.busy = true;
    const controller = new AbortController();
    const job = { source, controller, idle: true };
    current = job;
    try {
      observe();
      job.promise = task(controller.signal);
      return await job.promise;
    } catch (error) {
      if (!controller.signal.aborted) report(error);
    } finally {
      if (state.ready && !bot.currentWindow) observe();
      current = null;
      state.busy = false;
      (job.idle ? memory.checkpoint() : memory.save()).catch(report);
    }
  }

  async function act(source, plan, signal) {
    signal.throwIfAborted();
    if (!plan?.actions?.length) return [];
    const area = state.area;
    if (plan.actions.some(action => action.type !== "wait")) current.idle = false;
    state.lastPlanSummary = `[${source}] ${plan.summary ?? ""}`;
    // Let live viewers see a long journey before it ends. The action is
    // recorded as successful only after the actual result is observed.
    if (source === "auto" && plan.actions[0].type !== "wait") memory.save().catch(report);
    if (plan.say) await safeChat(bot, state, config.chatCooldownMs, plan.say);
    const results = await executeActions(bot, plan.actions, {
      config, state, signal, persistWaypoints: memory.save,
      afterAction(action, result) {
        if (state.ready && !bot.currentWindow) observe(action, result);
      }
    });
    state.lastResults = results;
    recordResults(area, plan, results, source, bot.entity.position);
    if (results.some(r => r.ok && r.type === "place_block") && !signal.aborted) {
      for (const structure of area.structures) {
        const { unknown } = inspectStructure(bot, structure);
        if (!unknown && structure.status === "complete") complete(area, structure.id, structure.label);
      }
    }
    if (plan.actions[0].type === "survey" && results[0]?.ok && !signal.aborted) {
      recordSurvey(bot, area, plan.actions[0].sector);
    }
    const waiting = results.length === 1 && results[0].ok && results[0].type === "wait";
    if (!waiting || Date.now() - (state.lastIdleLog ?? 0) >= 30000) {
      if (waiting) state.lastIdleLog = Date.now();
      console.log(`[alex] #${state.tickCount} ${state.personality.stage} ${state.lastPlanSummary.slice(0, 140)} ${results.map(r => r.type + "=" + r.reasonCode).join(" ")}`);
    }
    return results;
  }

  async function manual(action, success, reply) {
    if (state.safetyEnabled && emergency(bot, state.area)) return reply("waiting for danger to pass");
    const previous = current;
    interrupt();
    const id = requestId;
    if (previous) await previous.promise.catch(() => {});
    if (id !== requestId || !state.ready) return;
    const results = await run("owner", signal => act("owner", { actions: [action], summary: success }, signal));
    if (id !== requestId) return;
    reply(results?.[0]?.ok ? success : "action failed: " + (results?.[0]?.reasonCode ?? "busy"));
  }

  function escape() {
    if (!state.safetyEnabled) return;
    const danger = emergency(bot, state.area);
    if (!danger) return;
    if (current?.source === "escape") {
      if (danger.type === "surface" && current.danger !== "surface") interrupt("DANGER_ABORT");
      return;
    }
    if (danger.type !== "surface" && Date.now() - lastFlee < 1200) return;
    if (state.busy) {
      interrupt("DANGER_ABORT");
      return;
    }
    lastFlee = Date.now();
    return run("escape", async signal => {
      current.danger = danger.type;
      const summary = {
        surface: "Get out of liquid",
        cool_off: "Extinguish fire in shallow water",
        toggle_gate: "Shut the gate on danger",
        flee_hostiles: "Escaping nearby hostiles"
      }[danger.type];
      const results = await act("safety", {
        summary, actions: [danger]
      }, signal);
      if (danger.type === "flee_hostiles" && ["NO_PATH", "TIMEOUT"].includes(results[0]?.reasonCode) &&
          worn(bot, "off-hand")?.name === "shield" && emergency(bot, state.area)?.type === "flee_hostiles") {
        return act("safety", { summary: "Block while cornered", actions: [{ type: "guard" }] }, signal);
      }
      return results;
    });
  }

  async function tick(force = false) {
    if (!state.ready || closing || state.busy || (state.paused && !force)) return;
    state.tickCount++;
    if (state.safetyEnabled && emergency(bot, state.area)) return escape();
    await run("tick", async signal => {
      if (state.safetyEnabled && bot.food < 20 && (bot.food <= 15 || bot.health <= 15) && hasEdibleFood(bot)) {
        return act("safety", { summary: "Restoring hunger", actions: [{ type: "eat_food" }] }, signal);
      }
      const plan = buildAutonomyPlan(bot, state);
      if (plan) return act("auto", plan, signal);
      if (state.goalMode !== "manual" || !planner.available ||
          (!force && Date.now() - lastPlannerAt < config.llm.minIntervalMs)) return;
      lastPlannerAt = Date.now();
      const generated = await planner.plan({
        goal: state.goal, observation: buildObservation(bot, state),
        maxActions: config.maxActionsPerTick, signal
      });
      return act("llm", generated, signal);
    });
  }

  let loop;
  const safety = setInterval(() => {
    if (state.ready && !closing && (!state.paused || state.busy)) escape()?.catch(report);
  }, 300);

  bot.on("spawn", () => {
    if (closing) return;
    previousHealth = bot.health;
    delete state.rest;
    bot.pathfinder.setMovements(survivalMovements(bot, pathfinder.Movements));
    state.area = memory.area(dimensionOf(bot));
    state.ready = true;
    updateActivity();
    // Login duration varies. Give spawn packets a full interval to populate
    // nearby blocks and inventory before reconciling saved stations.
    clearInterval(loop);
    loop = setInterval(() => tick().catch(report), config.loopIntervalMs);
    observeChanges();
    console.log(`[alex] Spawned as ${bot.username}. ${state.personality.active} in ${dimensionOf(bot)}`);
    if (state.tickCount === 0) safeChat(bot, state, 0, "alex online. type !alex help").catch(report);
  });

  bot.on("death", () => {
    state.ready = false;
    interrupt();
    recordDeath(bot, memory);
    memory.save().catch(report);
  });
  bot.on("respawn", () => {
    state.ready = false;
    interrupt();
  });

  function receive(username, message, whisper) {
    if (username === bot.username || !state.ready || closing) return;
    if (username === config.ownerUsername && /^!alex(?:\s|$)/i.test(message.trim())) {
      const reply = text => {
        if (closing || !state.ready) return;
        const line = "[alex] " + cleanChatText(text).slice(0, 170);
        if (whisper || config.privateReplies) bot.whisper(username, line);
        else bot.chat(line);
      };
      handleCommand(runtime, message.trim().slice(5), reply).then(() => {
        if (updateActivity()) return memory.save();
      }).catch(error => {
        report(error);
        reply("command failed. Check the console.");
      });
    } else if (!whisper && config.llm.includeChat) {
      state.chatLog.push({ username, message: message.slice(0, 180) });
      if (state.chatLog.length > 10) state.chatLog.shift();
    }
  }
  bot.on("chat", (username, message) => receive(username, message, false));
  bot.on("whisper", (username, message) => receive(username, message, true));
  bot.on("error", report);
  bot.on("kicked", reason => console.error("[alex] Kicked:", reason));

  async function close() {
    if (closing) return;
    closing = true;
    clearInterval(loop);
    clearInterval(safety);
    clearTimeout(observationTimer);
    bot.inventory?.off("updateSlot", observeChanges);
    bot.off("heldItemChanged", observeChanges);
    bot.off("health", onHealth);
    if (state.ready && !bot.currentWindow) observe();
    if (state.ready) interrupt();
    state.ready = false;
    // Let cancellation finish before the next connection can use this world.
    await current?.promise?.catch(() => {});
    await memory.save();
  }
  return { ...runtime, close };
}
