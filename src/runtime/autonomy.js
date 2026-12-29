import { BRANCHES, branch, descend, updateCave, workshop } from "./cave.js";
import { recover } from "./recovery.js";
import { continueExpedition, prepareExpedition } from "./expedition.js";
import { bedtime, furnishShelter } from "./bed.js";
import { prospect } from "./prospect.js";
import { stockAction, updateStock } from "./stock.js";
import { stash, packRecoveryKit } from "./storage.js";
import { reserveTargets } from "./targets.js";
import { insideShelter, installGate, operateGate } from "./entrance.js";
import { expandGarden, tendGarden, waitForHarvest } from "./garden.js";
import { tendGrove } from "./grove.js";
import { inventorySnapshot, needsProtection, nextEquipmentUpgrade } from "../minecraft/inventory.js";
import { behindGate, findNearbyHostiles, isDark, shelterReason, needsEscape, routeThreat } from "../minecraft/survival.js";
import { nearbyPlacement } from "../minecraft/placement.js";
import { newDimension, point, dimensionOf } from "./memory.js";
import { complete, pursue, isBlocked, cooldown } from "./objectives.js";
import { production } from "./production.js";
import { beaconAt, planShelter, findSite, workOnStructure, inspectStructure } from "./builds.js";
import { createSurvey, DIAMOND, plan, travel, reconcileRecords } from "./resources.js";

const PERSONAS = ["default", "cave_dweller"];
export const listPersonalities = () => [...PERSONAS];
export const normalizePersonalityName = name => PERSONAS.includes(name) ? name : "default";
function stageOf(ctx) {
  const { shop, state, cave, targets, inv, core } = ctx;
  if (!cave) return !shop.hasPick ? "BASE-0" : !shop.stonePick ? "BASE-1" : !shop.ironPick ? "BASE-2" : "BASE-3";
  if (!core) return "CD-0";
  if (!shop.furnace && !shop.count("furnace") || inv.food < targets.food ||
    shop.count("torch") < targets.torch ||
    shop.count("coal") + shop.count("charcoal") < targets.fuel) return "CD-1";
  if (BRANCHES.some(name => state.waypoints[name]?.dimension !== dimensionOf(ctx.bot)) ||
    !shop.ironPick || shop.count("iron_ingot") < targets.iron) return "CD-2";
  return "CD-3";
}

function select(ctx, id, label, why, next) {
  if (!next) return null;
  if (ctx.cave) next.summary = "CaveDweller " + ctx.state.personality.stage + ": " + next.summary;
  return pursue(ctx.area, id, label, why, next);
}

function mark(name) {
  return plan("Mark " + name, { type: "set_waypoint", name });
}

function goHome(ctx, reason) {
  return select(ctx, "return", "Return to base", reason, travel("Move closer to base", ctx.home, 3));
}

// Regen depends on hunger and server rules. A safe pause can prevent a
// second fall or encounter, but a world with regen disabled must not hang.
function recuperate(ctx) {
  const { bot, state, area } = ctx;
  const now = Date.now();
  if (bot.health >= 18) {
    if (state.rest) complete(area, "heal", "Recover health");
    delete state.rest;
    return null;
  }
  if (state.safetyEnabled === false || bot.food < 18 || bot.entity.isInWater || bot.entity.isInLava ||
      !Number.isFinite(bot.health) || (bot.health > 12 && !state.rest)) return null;
  if (!state.rest || bot.health !== state.rest.health) state.rest = { health: bot.health, changedAt: now };
  if (now - state.rest.changedAt >= 15000) return null;
  return select(ctx, "heal", "Recover health", "Fed and clear of immediate danger.",
    plan("Rest for natural healing", { type: "wait", ms: 1000 }));
}

function safety(ctx) {
  const { bot, state, area, home, inv, cave, core, underground, shop } = ctx;
  const threats = findNearbyHostiles(bot, 14);
  if (state.safetyEnabled !== false && behindGate(bot, area, threats)) {
    return select(ctx, "shelter_night", "Take cover", "Hostiles outside.",
      plan("Keep the gate closed", { type: "wait", ms: 1000 }));
  }
  if (state.safetyEnabled !== false && needsEscape(bot, threats)) {
    return select(ctx, "escape", "Escape", "Hostiles nearby.", plan("Get clear", { type: "flee_hostiles" }));
  }
  const reason = shelterReason(bot);
  if (cave && !underground && (reason || threats.length)) {
    const name = core ? "home_core" : "surface_entry_main";
    if (home && bot.entity.position.distanceTo(home) > 4) {
      return select(ctx, "retreat", "Retreat underground", reason ?? "Surface exposure.",
        plan("Retreat to " + name, { type: "goto_waypoint", name, radius: 4, timeoutMs: 35000 }));
    }
  }
  if (reason && !underground) {
    const cover = reason === "Thunderstorm." ? "Storm shelter" : "Night shelter";
    const shelter = area.structures.find(s => s.id === "shelter" && s.status === "complete");
    const refuge = shelter ?? home;
    const inside = shelter && insideShelter(bot, shelter);
    const gate = operateGate(ctx, shelter, !inside);
    if (gate) return select(ctx, "shelter_night", "Take cover", reason, gate);
    const rest = inside && bedtime(ctx, shelter);
    if (rest) return select(ctx, "sleep", "Sleep at home", "Safe inside and alone in the Overworld.", rest);
    if (refuge && (shelter ? !inside : bot.entity.position.distanceTo(refuge) > 6) && !isBlocked(area, refuge)) {
      return select(ctx, "shelter_night", "Take cover", reason, travel(cover + ": return", refuge, shelter ? 0 : 3));
    }
    const lighting = inv.items.torch && isDark(bot) && Date.now() - (area.lastLightAt ?? 0) > 30000;
    const craft = !inv.items.torch && shop.count("stick") && shop.has(["coal", "charcoal"]);
    return select(ctx, "shelter_night", "Take cover", reason, lighting
      ? plan(cover + ": light the perimeter", { type: "place_block", block: "torch" })
      : craft ? shop.make("torch") : plan(cover + ": hold position", { type: "wait", ms: 500 }));
  }
  return threats.length ? null : recuperate(ctx);
}

function surveyNext(ctx) {
  const { bot, area, home, shop, inv, cave, underground } = ctx;
  if (cave && underground && ctx.core) {
    if (shop.stonePick && inv.items.torch >= 6 && inv.food >= 3 && inv.free >= 3 && bot.health >= 16) {
      const next = branch(ctx);
      if (next) return next;
    }
    const maintenance = bot.entity.position.distanceTo(home) > 4 && !isBlocked(area, home)
      ? travel("Return to the workshop", home, 1)
      : plan("Check supplies at the underground base", { type: "wait", ms: 1000 });
    return { ...maintenance, maintenance: true };
  }
  area.surveyIndex ??= 0;
  // Sweep bounded rings instead of picking random destinations indefinitely.
  for (let n = 0; n < 24; n++) {
    const i = area.surveyIndex % 24;
    const radius = 12 + Math.floor(i / 8) * 12;
    const angle = i * Math.PI / 4;
    const pos = point({ x: home.x + radius * Math.cos(angle), y: home.y, z: home.z + radius * Math.sin(angle) });
    const visited = area.sectors?.[i];
    if (isBlocked(area, pos) || (visited && Date.now() - visited.at < 600000 &&
        Math.hypot(pos.x - bot.entity.position.x, pos.z - bot.entity.position.z) > 4)) {
      area.surveyIndex++;
      continue;
    }
    if (Math.hypot(pos.x - bot.entity.position.x, pos.z - bot.entity.position.z) > 4) {
      return plan("Scout sector " + (i + 1), { type: "survey", sector: i, ...pos, radius: 3, timeoutMs: 18000 });
    }
    area.surveyIndex++;
    if (shop.stonePick && inv.items.torch > 4 && (inv.items.cobblestone ?? 0) >= 1 &&
        area.structures.length < 6 && !area.structures.some(s => bot.entity.position.distanceTo(s) < 12)) {
      const site = nearbyPlacement(bot, "cobblestone");
      if (site && ["air", "cave_air"].includes(bot.blockAt(site.offset(0, 1, 0))?.name) &&
          ["air", "cave_air"].includes(bot.blockAt(site.offset(0, 2, 0))?.name)) {
        const beacon = beaconAt(site, area.structures.filter(s => s.id.startsWith("beacon")).length + 1);
        area.structures.push(beacon);
        return workOnStructure(ctx, beacon);
      }
    }
  }
  if (bot.entity.position.distanceTo(home) > 5 && !isBlocked(area, home)) return travel("Return with survey results", home);
  return plan("Rest while routes clear", { type: "wait", ms: 1000 });
}

function chooseProject(ctx) {
  const { bot, area, home, inv, shop, cave, policy, underground, core, survey, state } = ctx;
  const choose = (...args) => select(ctx, ...args);
  const done = (id, label) => complete(area, id, label);
  const { food: foodTarget, torch: torchTarget, iron: ironTarget, fuel: fuelTarget } = ctx.targets;
  const equipment = nextEquipmentUpgrade(bot);
  if (equipment) return choose("equip", "Equip gear", "Better protection is available.", plan("Equip " + equipment.item, equipment));
  const shelter = area.structures.find(s => s.id === "shelter");
  const exit = operateGate(ctx, shelter, true);
  if (exit) return choose("gate", "Open the shelter", "Make the doorway passable.", exit);
  const recovery = recover(ctx);
  if (recovery) return choose("recover", "Recover gear", "Recent death in daylight.", recovery);
  const trip = continueExpedition(ctx);
  if (trip) {
    const mine = area.mine;
    return choose("deep_mine", mine.status === "returning" ? "Return from the mine" : "Prospect for diamonds",
      mine.reason ? "Return reason: " + mine.reason + "." : "Maintain the lit route toward Y " + mine.targetY + ".", trip);
  }
  const storage = stash(ctx);
  if (storage) return choose("storage", "Organize supplies", "Keep room for drops.", storage);
  if (bot.entity.position.distanceTo(home) > 55) return goHome(ctx, "Reached the exploration boundary.");
  if (cave && core && !underground) {
    area.surfaceSince ??= Date.now();
    if (Date.now() - area.surfaceSince >= (policy.maxSurfaceMinutesPerTrip ?? 6) * 60000) {
      return goHome(ctx, "Surface trip time limit.");
    }
  } else area.surfaceSince = null;
  const garden = !(cave && underground && shelterReason(bot)) && tendGarden(ctx);
  if (garden) return choose("garden", "Grow food", "Maintain a renewable food supply.", garden);
  if (!cave && bot.food > 8) {
    const tree = tendGrove(ctx);
    if (tree) return choose("grove", "Tend trees", "Collect fallen supplies and replace harvested trees.", tree);
  }
  if (inv.food || bot.food > 6) delete state.waitingForHarvest;
  if (inv.food >= foodTarget) done("food", "Stock food");
  else {
    const food = shop.food(foodTarget - inv.food);
    if (food) return choose("food", "Stock food", "Low food reserve.", food);
    const planting = expandGarden(ctx);
    if (planting) return choose("garden", "Grow food", "Start a renewable food supply.", planting);
    if (bot.food <= 6 && !inv.food) return choose("forage", "Find food", "Hunger is critical.",
      waitForHarvest(ctx) ?? surveyNext(ctx));
  }

  if (shop.furnace?.batch && (Date.now() >= shop.furnace.batch.checkAt || shop.furnace.batch.needsFuel)) {
    const collect = shop.smelt();
    if (collect) return choose("smelt", "Tend furnace", "Check fuel and collect output.", collect);
  }
  if (area.stock && !area.stock.completedAt) {
    const action = stockAction(ctx);
    const order = area.stock;
    order.waiting = !action;
    if (action) return choose("stock_" + order.item,
      "Stock " + order.item.replaceAll("_", " ") + " " + order.progress + "/" + order.count,
      "Owner supply request.", action);
  }
  if (cave && core && underground && area.cave) {
    const build = workshop(ctx);
    if (build) return choose(area.cave.room?.status === "clear" ? "workshop" : "chamber",
      "Prepare the underground workshop", "Keep stations beside the exit aisle.", build);
    if (area.cave.room?.status === "obstructed") {
      return choose("chamber", "Check the workshop site", "A protected block or an unsafe floor is in the way.",
        plan("Wait for the workshop site to clear", { type: "wait", ms: 1000 }));
    }
  }
  const stage = state.personality.stage;
  if (cave && BRANCHES.every(name => state.waypoints[name]?.dimension === dimensionOf(bot))) {
    done("branches", "Map both mine branches");
  }
  if (stage === "CD-2" && underground && shop.stonePick && inv.free >= 3 && bot.health >= 16 && inv.items.torch >= 4) {
    const route = branch(ctx);
    if (route) return choose("branches", "Map mine branches", "Establish two return routes.", route);
  }
  if (stage === "CD-3" && !shop.count("shield") && !inv.equipment["off-hand"]) {
    const shield = shop.make("shield");
    if (shield) return choose("shield", "Craft shield", "Protect the mining route.", shield);
  }

  if (shop.hasPick) done("pick", "Obtain a pickaxe");
  else {
    const tool = shop.retrieve(["diamond_pickaxe", "iron_pickaxe", "stone_pickaxe", "wooden_pickaxe"]) ??
      shop.make("wooden_pickaxe");
    if (tool) return choose("pick", "Obtain a pickaxe", "Unlock stone mining.", tool);
  }
  const picks = inv.tools.filter(t => t.name.endsWith("_pickaxe"));
  if (picks.length && picks.every(t => t.uses <= 6)) {
    const spare = shop.make("stone_pickaxe") ?? shop.make("wooden_pickaxe");
    if (spare) return choose("spare", "Make a spare pickaxe", "Mining tools almost worn out.", spare);
  }
  if (cave && !core && !underground && shop.hasPick) {
    // Pack wood before the descent. Don't excavate stone from the staircase
    // floor for upgrades until Alex has reached the intended base level.
    const planks = Object.entries(inv.items).filter(([k]) => k.endsWith("_planks")).reduce((n, [, c]) => n + c, 0);
    if (planks < 16) {
      const supplies = shop.planks(16);
      if (supplies) return choose("pack", "Pack for the descent", "Take wood below ground.", supplies);
    }
    const step = descend(ctx);
    if (step) return choose("descend", "Establish underground base", "Find lower ground.", step);
  }
  if (cave && core && underground && !area.cave && shop.count("torch") > 0 && isDark(bot) &&
      Date.now() - (area.lastLightAt ?? 0) > 30000 && bot.blockAt?.(bot.entity.position)?.light < 6) {
    return choose("illuminate", "Light the tunnel", "Keep a lit route home.",
      plan("Place a route torch", { type: "place_block", block: "torch" }));
  }
  if (shop.stonePick) done("stone", "Reach stone tools");
  else if (shop.hasPick) {
    const stone = shop.make("stone_pickaxe");
    if (stone) return choose("stone", "Reach stone tools", "Unlock iron ore.", stone);
  }
  if (shop.chest) done("chest", "Install storage");
  else if (!area.chests.some(chest => !chest.merged) && area.chests.length < 4 && shop.hasPick) {
    const next = shop.setup("chest");
    if (next) return choose("chest", "Install storage", "Bank surplus near home.", next);
  }
  if (shop.furnace) done("furnace", "Install furnace");
  else if (shop.hasPick) {
    const next = shop.setup("furnace");
    if (next) return choose("furnace", "Install furnace", "Process ore and food.", next);
  }

  if (shop.count("torch") >= torchTarget) done("lights", "Stock torches");
  else if (shop.hasPick) {
    const needed = torchTarget - shop.count("torch");
    const lights = shop.retrieve(["torch"], needed) ?? shop.make("torch", { needed });
    if (lights) return choose("lights", "Stock torches", "Prepare for darkness.", lights);
  }

  if (shop.ironPick) done("iron_pick", "Reach iron tools");
  else if (shop.stonePick) {
    const tool = shop.make("iron_pickaxe");
    if (tool) return choose("iron_pick", "Reach iron tools", "Unlock diamond mining.", tool);
  }

  const builds = area.structures;
  if (!cave && shop.chest && shop.stonePick && !builds.some(s => s.id === "shelter") &&
      shop.nearHome && Date.now() >= (area.siteCheckAt ?? 0)) {
    const site = findSite(bot, home, area);
    if (site) builds.unshift(planShelter(bot, site));
    else area.siteCheckAt = Date.now() + 120000;
  }
  for (const structure of builds) {
    if (structure.status === "complete" && bot.entity.position.distanceTo(structure) > 16) continue;
    const next = workOnStructure(ctx, structure);
    if (next) return choose(structure.id, structure.label, "Maintain a usable base and lit routes.", next);
  }
  if (!cave && shelter?.status === "complete") {
    const gate = installGate(ctx, shelter);
    if (gate) return choose("gate", "Fit a shelter gate", "Keep hostiles outside at night.", gate);
    const bed = furnishShelter(ctx, shelter);
    if (bed) return choose("bed", "Furnish the shelter", "Prepare a bed for safe nights.", bed);
  }

  if (shop.stonePick) {
    const armor = [["off-hand", "shield"], ["torso", "iron_chestplate"], ["legs", "iron_leggings"],
      ["head", "iron_helmet"], ["feet", "iron_boots"]];
    for (const [slot, item] of armor) {
      if (!needsProtection(bot, slot) || shop.count(item)) {
        if (inv.equipment[slot]?.name === item) done(item, "Equip " + item);
        continue;
      }
      const next = shop.make(item);
      if (next) return choose(item, "Craft " + item.replaceAll("_", " "), "Improve defenses.", next);
      break;
    }
    if (shop.count("iron_ingot") < ironTarget) {
      const next = shop.iron(ironTarget);
      if (next) return choose("iron", "Stock iron", "Keep repair materials.", next);
    }
    if (shop.count("coal") + shop.count("charcoal") < fuelTarget) {
      const next = shop.fuel();
      if (next) return choose("coal", "Stock fuel", "Keep the furnace running.", next);
    }
  }
  const expand = inv.food >= foodTarget && expandGarden(ctx);
  if (expand) return choose("garden", "Grow food", "Plant crops beside water.", expand);
  if (shop.stonePick && !shop.has(["stone_axe", "iron_axe", "diamond_axe", "netherite_axe"])) {
    const axe = shop.make("stone_axe");
    if (axe) return choose("axe", "Craft an axe", "Speed up future wood trips.", axe);
  } else if (shop.stonePick) done("axe", "Craft an axe");
  if (shop.ironPick && !shop.has(["diamond_pickaxe", "netherite_pickaxe"])) {
    const next = shop.count("diamond") >= 3 ? shop.make("diamond_pickaxe") : survey.mine(DIAMOND);
    if (next) return choose("diamond", "Reach diamond tools", "Upgrade the mining kit.", next);
  } else if (shop.ironPick) done("diamond", "Reach diamond tools");

  const kit = packRecoveryKit(ctx, foodTarget, torchTarget);
  if (kit) return choose("kit", "Prepare a recovery kit", "Keep food, lights and a pickaxe at base.", kit);
  const mine = prospect(ctx);
  if (mine) return choose("prospect", "Prospect for iron", "No exposed iron on the survey route.", mine);
  const deep = prepareExpedition(ctx);
  if (deep) return choose("deep_mine", "Prepare a diamond expedition", "Pack for a deeper mine.", deep);
  const remainingLights = 5 - area.structures.filter(s => s.id.startsWith("beacon_")).length;
  if (!cave && remainingLights > 0 && shop.ironPick && shop.nearHome && inv.free >= 3 &&
      builds.some(s => s.id === "shelter" && s.status === "complete") &&
      shop.count("cobblestone") < remainingLights) {
    const stone = shop.retrieve(["cobblestone"], remainingLights - shop.count("cobblestone")) ??
      shop.stone();
    if (stone) return choose("markers", "Stock trail markers", "Mark surveyed routes with lights.", stone);
  }

  if (cave && core && underground && inv.food < foodTarget && !shelterReason(bot) &&
      state.waypoints.surface_entry_main && Date.now() >= (area.nextForageAt ?? 0)) {
    area.nextForageAt = Date.now() + 180000;
    return choose("forage", "Restock food", "Visit the surface during daylight.",
      plan("Use the main exit", { type: "goto_waypoint", name: "surface_entry_main", radius: 2 }));
  }
  if (cave && core && !underground) return goHome(ctx, "Finish the surface trip.");
  const expedition = surveyNext(ctx);
  if (cave && core && underground) {
    if (expedition.maintenance) {
      return choose("maintain", "Maintain the mine", "Check conditions before the next expedition.", expedition);
    }
    return choose("branches", "Map mine branches", "Look for exposed resources on short lit routes.", expedition);
  }
  if (Object.keys(area.sectors ?? {}).length >= 24 && expedition.actions[0].type !== "survey") {
    done("survey", "Map the neighborhood");
    return choose("maintain", "Maintain base", "All sectors surveyed.", expedition);
  }
  return choose("survey", "Explore nearby terrain", "Look for missing resources.", expedition);
}

export function buildAutonomyPlan(bot, state) {
  if (!state.autonomyEnabled || state.goalMode === "manual") return null;
  const area = state.area ??= newDimension();
  const inv = inventorySnapshot(bot);
  const cave = state.personality?.active === "cave_dweller";
  const policy = state.personality?.policy ?? {};
  const here = dimensionOf(bot);
  const waypoint = name => state.waypoints[name]?.dimension === here ? state.waypoints[name] : null;
  const core = waypoint("home_core");
  const entry = waypoint("surface_entry_main");
  const depth = cave ? (core ? Math.floor(core.y) : area.cave?.targetY ??
    Math.max(policy.undergroundBaseDepthTarget ?? 56, Math.floor((entry ?? bot.entity.position).y) - 44,
      (bot.game.minY ?? -64) + 12)) : 56;
  const underground = Math.floor(bot.entity.position.y) <= depth;
  const homeName = cave ? (core || underground ? "home_core" : "surface_entry_main") : "home";
  const home = waypoint(homeName) ?? area.anchor;
  const targets = reserveTargets(state.personality);
  const ctx = { bot, state, area, inv, cave, policy, depth, underground, core, home, targets };
  if (cave) updateCave(ctx);
  reconcileRecords(bot, area);
  updateStock(area, inv);
  ctx.survey = createSurvey(bot, area);
  ctx.shop = production({ ...ctx, home: home ?? bot.entity.position });
  const stage = stageOf(ctx);
  if (state.personality && state.personality.stage !== stage) {
    state.personality.stage = stage;
    state.personality.lastStageChangeAt = new Date().toISOString();
  }
  if (!home) {
    if (!state.waypoints[homeName]) return select(ctx, "base", "Establish base", "Need a return route.", mark(homeName));
    area.anchor = point(bot.entity.position);
    ctx.home = area.anchor;
  }
  complete(area, "base", "Establish base");
  for (const s of area.structures) {
    if (bot.entity.position.distanceTo(s) <= 16) inspectStructure(bot, s);
  }
  const urgent = safety(ctx);
  if (!urgent && area.stuck?.retryAt > Date.now() && bot.entity.position.distanceTo(area.stuck) <= 2) {
    const rest = plan("No route from here. Allow time for the terrain to change.", { type: "wait", ms: 1000 });
    if (area.current) area.current.next = rest.summary;
    return rest;
  }
  const next = urgent ?? chooseProject(ctx);
  if (!urgent && cave && core && underground && shelterReason(bot)) {
    const action = next.actions[0];
    const target = action.position ?? action.table ?? (action.type === "goto_waypoint" ? waypoint(action.name) : action);
    if (target?.y > core.y + 2) {
      const wait = plan(shelterReason(bot) === "Thunderstorm." ? "Stay below ground until the storm clears" :
        "Stay below ground until daylight", { type: "wait", ms: 1000 });
      area.current.next = wait.summary;
      return { ...wait, objective: next.objective };
    }
  }
  const threat = state.safetyEnabled !== false && routeThreat(bot, next.actions[0], state);
  if (threat) {
    const hold = plan("Wait for " + threat + " near the destination to clear", { type: "wait", ms: 1000 });
    area.current.next = hold.summary;
    return { ...hold, objective: next.objective };
  }
  if (urgent) return urgent;
  const retry = cooldown(area, next);
  if (!retry) return next;
  const wait = plan("Retry later after " + retry.reason, { type: "wait", ms: 500 });
  const alternate = next.objective !== "deep_mine" && ["NO_PATH", "PLACEMENT_FAILED", "NO_RECIPE"].includes(retry.reason)
    ? surveyNext(ctx) : wait;
  const fallback = cooldown(area, alternate) ? wait : alternate;
  area.current.next = fallback.summary;
  return { ...fallback, objective: next.objective };
}
