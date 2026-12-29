import { findNearbyHostiles } from "../minecraft/survival.js";
import { inventorySnapshot } from "../minecraft/inventory.js";
import { listPersonalities } from "./autonomy.js";
import { inspectStructure } from "./builds.js";
import { describeObjective } from "./objectives.js";
import { normalizeWaypointName } from "./waypoints.js";
import { dimensionOf } from "./memory.js";
import { STOCK_ITEMS, stockStatus, updateStock } from "./stock.js";
import { changeLines } from "./ledger.js";
import { missingGoals, supplyReport } from "./targets.js";

const coords = p => [p.x, p.y, p.z].map(Math.floor).join(",");
const list = counts => Object.entries(counts).sort((a, b) => b[1] - a[1])
  .map(([name, count]) => name + " x" + count).join(", ") || "empty";

export function personality(config, active, allowHotSwap) {
  const policy = config.autonomy.personality.policies[active] ?? { profile: "default" };
  let hash = 0;
  for (const ch of JSON.stringify(policy)) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return {
    active, policy, allowHotSwap,
    stage: active === "cave_dweller" ? "CD-0" : "BASE-0",
    lastStageChangeAt: new Date().toISOString(),
    policyHash: hash.toString(16).padStart(8, "0")
  };
}

const HELP = {
  main: "status why needs stats journal inv gear find log chests builds garden recovery stock wp home come follow pause resume tick goal auto mode persona safety save. Try help goals.",
  wp: "wp set/goto/del/info <name> | wp list",
  persona: "persona list | set <default|cave_dweller> | stage | lock | unlock",
  goals: "stock <item> <1-64> runs locally. goal <task> uses a model. mode auto resumes projects. pause stops work.",
  stock: "stock <item> <1-64> | stock list | stock cancel. Counts pack and recorded chest contents. Example: stock torch 32."
};

export async function handleCommand(runtime, text, reply) {
  const { bot, config, state, memory, interrupt, manual, tick } = runtime;
  const { area } = state;
  const [first = "help", ...rest] = text.trim().split(/\s+/);
  const command = first.toLowerCase() || "help";
  const args = rest.join(" ");
  const sub = rest[0]?.toLowerCase();
  const inv = inventorySnapshot(bot);
  const name = normalizeWaypointName(rest.slice(1).join(" "));
  const waypoint = state.waypoints[name];
  const auto = state.autonomyEnabled && state.goalMode === "auto";
  const describe = item => item ? item.name + (item.uses == null ? "" : `(${item.uses})`) : "-";

  function page(entries) {
    const index = Math.max(0, (Number.parseInt(rest.at(-1), 10) || 1) - 1);
    const pages = [];
    let line = "";
    for (const entry of entries) {
      if (line && line.length + entry.length > 135) {
        pages.push(line);
        line = "";
      }
      line += (line ? ", " : "") + entry;
    }
    if (line) pages.push(line);
    if (!pages.length) return reply("none recorded");
    return reply(`[${Math.min(index + 1, pages.length)}/${pages.length}] ${pages[Math.min(index, pages.length - 1)]}`);
  }
  switch (command) {
    case "help":
      return reply(Object.hasOwn(HELP, sub) ? HELP[sub] : HELP.main);
    case "pause":
    case "stop":
      state.paused = true;
      interrupt();
      return reply("paused");
    case "resume":
      state.paused = false;
      return reply("resumed");
    case "status":
      return reply(`paused=${state.paused} safety=${state.safetyEnabled} auto=${state.autonomyEnabled} mode=${state.goalMode} hp=${Math.round(bot.health)} food=${bot.food} hostiles=${findNearbyHostiles(bot).length} deaths=${memory.data.deaths} ${state.personality.stage} ${auto ? area.current?.label ?? "planning" : state.goal}`);
    case "stats": {
      const stats = area.stats;
      const model = runtime.planner.status();
      return reply(`OK=${stats?.ok ?? 0} failed=${stats?.failed ?? 0} deaths=${memory.data.deaths} safety stops=${stats?.safetyStops ?? 0} planner=${model.provider} calls left=${model.remaining}/${model.budget} ${list(stats?.reasons ?? {})}`);
    }
    case "why":
    case "plan":
      return reply(auto ? describeObjective(area) : `${state.goal}. ${state.lastPlanSummary}`);
    case "journal":
      return page([...Object.values(area.milestones)].sort((a, b) => b.at - a.at).map(m => m.label));
    case "needs":
      return page(missingGoals(supplyReport(bot, state, inv)));
    case "log":
      return page(changeLines(area, sub && !/^\d+$/.test(sub) ? sub : ""));
    case "recovery": {
      const death = area.lastDeath;
      if (!death) return reply("No death recorded in this dimension.");
      return page(["Last death @" + coords(death), ...Object.entries(death.carried ?? {}).map(([item, count]) =>
        item + " before x" + count + " targeted pickups x" + (death.recovered?.[item] ?? 0))]);
    }
    case "inv":
    case "inventory":
      return page([`${inv.free} free slots`, ...list(inv.items).split(", ")]);
    case "gear":
    case "eq":
      return page(Object.entries(inv.equipment).map(([slot, item]) => slot + "=" + describe(item))
        .concat(inv.tools.map(describe)));
    case "chests":
      return page(area.chests.flatMap(chest => {
        const label = "@" + coords(chest);
        if (chest.merged) return [label + " merged, skipped"];
        if (!chest.checkedAt) return [label + " unchecked"];
        return [label + " last seen " + (chest.free ?? "?") + " free", ...list(chest.items).split(", ")];
      }));
    case "find": {
      if (!sub || !/^[a-z0-9_]{1,60}$/.test(sub)) return reply("find <item>. Example: find iron_ingot");
      const entries = [sub + " in pack x" + (inv.items[sub] ?? 0)];
      for (const [slot, gear] of Object.entries(inv.equipment)) {
        if (gear?.name === sub) entries.push("equipped " + slot);
      }
      for (const chest of area.chests) {
        if (chest.items[sub]) entries.push("chest @" + coords(chest) + " x" + chest.items[sub]);
      }
      for (const site of area.resources) {
        if (site.name === sub) entries.push("seen @" + coords(site));
      }
      return page(entries);
    }
    case "stock": {
      if (!sub) return reply(stockStatus(area, inv));
      if (sub === "list") return page(STOCK_ITEMS.filter(item => bot.registry.itemsByName[item]));
      if (sub === "cancel") {
        delete area.stock;
        if (area.current?.id.startsWith("stock_")) interrupt();
        await memory.save();
        return reply("stock target cleared");
      }
      const count = Number(rest[1]);
      if (rest.length !== 2 || !STOCK_ITEMS.includes(sub) || !bot.registry.itemsByName[sub] ||
          !Number.isInteger(count) || count < 1 || count > 64) return reply(HELP.stock);
      interrupt();
      area.stock = { item: sub, count, startedAt: Date.now() };
      state.goalMode = "auto";
      state.autonomyEnabled = true;
      updateStock(area, inv);
      await memory.save();
      return reply(stockStatus(area, inv) + (state.paused ? " Paused." : ""));
    }
    case "garden":
      return page([...(area.garden ?? []).map(p => `${p.crop} @${coords(p)} ${p.status} harvested=${p.harvests}`),
        ...(area.grove ?? []).map(p => `${p.sapling} @${coords(p)} ${p.status} replanted=${p.cycles}`)]);
    case "builds":
      for (const structure of area.structures) inspectStructure(bot, structure);
      return page([...area.structures.map(s => `${s.label} @${coords(s)} ${s.confirmed}/${s.blocks.length} ${s.status}`),
        ...area.structures.filter(s => s.bed).map(s => `${s.bed.name} @${coords(s.bed)} nights=${s.bed.nights}`),
        ...(area.mine ? [`${area.mine.purpose === "diamond" ? "Diamond" : "Iron"} mine @${coords(area.mine.entrance)} ${area.mine.route.length} steps, ${area.mine.lights.length} lights, ${area.mine.status}`] : []),
        ...(area.quarry ? [`Quarry @${coords(area.quarry.entrance)} ${area.quarry.route.length} steps, ${area.quarry.lights.length} lights, ${area.quarry.status}`] : []),
        ...(area.cave ? [`Cave @${coords(area.cave.entrance)} ${area.cave.route.length} steps, ${area.cave.status}`,
          ...Object.entries(area.cave.branches).map(([id, path]) => `${id} ${path.route.length}/10, ${path.status}`)] : []),
        ...area.stations.map(s => `${s.name} @${coords(s)}`), ...area.chests.map(s => `chest @${coords(s)}`)]);
    case "goal":
    case "mission":
      if (!args) return reply(auto ? describeObjective(area) : state.goal);
      if (!runtime.planner.available) return reply("Manual goals need a model key. Use mode auto for local projects.");
      interrupt();
      state.goal = args.slice(0, 240);
      state.goalMode = "manual";
      return reply("new goal: " + state.goal);
    case "auto":
    case "safety": {
      const field = command === "auto" ? "autonomyEnabled" : "safetyEnabled";
      if (["on", "off"].includes(sub)) {
        interrupt();
        state[field] = sub === "on";
      }
      return reply(command + "=" + state[field] + (command === "auto" ? " mode=" + state.goalMode : ""));
    }
    case "mode":
      if (["manual", "auto"].includes(sub)) {
        interrupt();
        state.goalMode = sub;
        if (sub === "auto") {
          state.goal = config.initialGoal;
          state.autonomyEnabled = true;
        }
      }
      return reply("mode=" + state.goalMode);
    case "persona":
    case "personality": {
      const current = state.personality;
      if (sub === "list") return reply(listPersonalities().join(", "));
      if (sub === "set") {
        if (!current.allowHotSwap) return reply("persona locked");
        const requested = rest[1]?.toLowerCase();
        if (!listPersonalities().includes(requested)) return reply(HELP.persona);
        interrupt();
        state.personality = personality(config, requested, true);
        state.goalMode = "auto";
      } else if (sub === "lock" || sub === "unlock") {
        current.allowHotSwap = sub === "unlock";
      } else if (sub && sub !== "stage") return reply(HELP.persona);
      const { active, allowHotSwap, stage } = state.personality;
      if (sub && sub !== "stage") {
        memory.data.personality = { active, allowHotSwap };
        await memory.save();
      }
      return reply(`persona=${active} stage=${stage} hotSwap=${allowHotSwap}`);
    }
    case "wp":
    case "waypoint": {
      if (sub === "list") return page(Object.keys(state.waypoints).sort());
      if (!name) return reply(HELP.wp);
      if (sub === "info") return reply(waypoint ? `${name} @${coords(waypoint)} ${waypoint.dimension}` : "unknown waypoint");
      if (sub === "goto") return manual({ type: "goto_waypoint", name, timeoutMs: 45000 }, "moved to waypoint: " + name, reply);
      if (sub === "set") return manual({ type: "set_waypoint", name }, "waypoint set: " + name, reply);
      if (["del", "delete", "rm"].includes(sub)) return manual({ type: "delete_waypoint", name }, "waypoint deleted: " + name, reply);
      return reply(HELP.wp);
    }
    case "home": {
      const choices = state.personality.active === "cave_dweller"
        ? ["home_core", "surface_entry_main", "home"] : ["home", "home_core", "surface_entry_main"];
      const target = choices.find(key => state.waypoints[key]?.dimension === dimensionOf(bot));
      if (!target) return reply("No home in this dimension.");
      return manual({ type: "goto_waypoint", name: target, timeoutMs: 45000 }, "arrived home", reply);
    }
    case "come": {
      const pos = bot.players[config.ownerUsername]?.entity?.position;
      if (!pos) return reply("owner not visible");
      return manual({ type: "move_to", x: pos.x, y: pos.y, z: pos.z, radius: 2 }, "arrived", reply);
    }
    case "follow":
      return manual({ type: "follow_player", username: config.ownerUsername, distance: 2,
        durationMs: Math.max(1, Math.min(30, Number(sub) || 15)) * 1000 }, "finished following", reply);
    case "tick":
      if (state.busy) return reply("busy");
      reply("forcing one tick");
      return tick(true);
    case "save":
      memory.observe(bot);
      await memory.save();
      return reply("world memory saved");
    default:
      return reply("unknown command. Try !alex help");
  }
}
