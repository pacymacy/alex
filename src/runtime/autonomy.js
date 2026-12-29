import { tendGarden } from "./garden.js";
import { inventorySnapshot, nextEquipmentUpgrade } from "../minecraft/inventory.js";
import { findNearbyHostiles, isDark, isNight, needsEscape } from "../minecraft/survival.js";
import { nearbyPlacement } from "../minecraft/placement.js";
import { newDimension, point, dimensionOf } from "./memory.js";
import { complete, pursue, isBlocked, cooldown } from "./objectives.js";
import { production } from "./production.js";
import { beaconAt, shelterAt, findSite, workOnStructure, inspectStructure } from "./builds.js";
import { createSurvey, DIAMOND, plan, travel, reconcileStations, tunnelStep } from "./resources.js";

const PERSONAS = ["default", "cave_dweller"];
export const listPersonalities = () => [...PERSONAS];
export const normalizePersonalityName = name => PERSONAS.includes(name) ? name : "default";
const reserve = {
  cobblestone: 64, cobbled_deepslate: 64, stone: 32, dirt: 16, granite: 8, andesite: 8,
  diorite: 8, gravel: 8, coal: 24, redstone: 8, lapis_lazuli: 8, copper_ingot: 8,
  raw_copper: 8, gold_ingot: 8, diamond: 3, iron_ingot: 16, bone: 8, string: 8,
  rotten_flesh: 0, spider_eye: 0, wheat_seeds: 8, flint: 4
};

function stageOf(ctx) {
  const { shop, state, cave, policy, inv, core } = ctx;
  if (!cave) return !shop.hasPick ? "BASE-0" : !shop.stonePick ? "BASE-1" : !shop.ironPick ? "BASE-2" : "BASE-3";
  if (!core) return "CD-0";
  if (!shop.furnace && !shop.count("furnace") || inv.food < (policy.minFoodReserve ?? 8) ||
    shop.count("torch") < (policy.minTorchReserve ?? 32) ||
    shop.count("coal") + shop.count("charcoal") < (policy.minCoalReserve ?? 12)) return "CD-1";
  if (!state.waypoints.mine_branch_alpha || !state.waypoints.mine_branch_beta ||
    !shop.ironPick || shop.count("iron_ingot") < (policy.minIronReserve ?? 12)) return "CD-2";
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

function safety(ctx) {
  const { bot, state, area, home, inv, cave, core, underground, shop } = ctx;
  const threats = findNearbyHostiles(bot, 14);
  if (state.safetyEnabled !== false && needsEscape(bot, threats)) {
    return select(ctx, "escape", "Escape", "Hostiles nearby.", plan("Get clear", { type: "flee_hostiles" }));
  }
  if (cave && !underground && (isNight(bot) || threats.length)) {
    const name = core ? "home_core" : "surface_entry_main";
    if (home && bot.entity.position.distanceTo(home) > 4) {
      return select(ctx, "retreat", "Retreat underground", "Surface exposure.",
        plan("Retreat to " + name, { type: "goto_waypoint", name, radius: 4, timeoutMs: 35000 }));
    }
  }
  if (isNight(bot) && !underground) {
    const shelter = area.structures.find(s => s.id === "shelter" && s.status === "complete");
    const refuge = shelter ?? home;
    if (refuge && bot.entity.position.distanceTo(refuge) > (shelter ? 2 : 6)) {
      return select(ctx, "shelter_night", "Take cover", "Nightfall.", travel("Night shelter: return", refuge, shelter ? 0 : 3));
    }
    const lighting = inv.items.torch && isDark(bot) && Date.now() - (area.lastLightAt ?? 0) > 30000;
    const craft = !inv.items.torch && shop.count("stick") && shop.has(["coal", "charcoal"]);
    return select(ctx, "shelter_night", "Take cover", "Nightfall.", lighting
      ? plan("Night shelter: light the perimeter", { type: "place_block", block: "torch" })
      : craft ? shop.make("torch") : plan("Night shelter: hold position", { type: "wait", ms: 500 }));
  }
  return null;
}

function stash(ctx) {
  const { shop, inv, area, bot } = ctx;
  const chest = area.chests.find(c => !isBlocked(area, c) && (c.free !== 0 || !c.checkedAt));
  const surplus = Object.entries(inv.items).filter(([name, count]) => count > reserve[name])
    .sort(([a, x], [b, y]) => y - reserve[b] - (x - reserve[a]));
  if (chest && (inv.free <= 4 || shop.nearHome)) {
    if (!chest.checkedAt || Date.now() - chest.checkedAt > 300000) {
      return plan("Check stored supplies", { type: "inspect_chest", position: point(chest) });
    }
    const entry = surplus.find(([name, count]) => count - reserve[name] >= (inv.free <= 4 ? 1 : 16));
    if (entry) {
      const [item, count] = entry;
      return plan("Store spare " + item, { type: "store_items", position: point(chest), item, count: count - reserve[item] });
    }
  }
  if (inv.free > 2 || !surplus.length) return null;
  if (inv.items.chest && !chest && area.chests.length < 4) return shop.setup("chest");
  if (area.chests.length) return null;
  if (bot.inventory.items().some(i => inv.items[i.name] - i.count >= reserve[i.name] && reserve[i.name] <= 16) ||
      surplus.some(([name, count]) => name === "cobblestone" && count > 192)) {
    return plan("Emergency inventory cleanup", { type: "drop_items", minFreeSlots: 4 });
  }
  return null;
}

function recover(ctx) {
  const { area, bot, inv } = ctx;
  const death = area.lastDeath;
  if (!death || death.done || death.attempts >= 2 || Date.now() - death.at > 240000 ||
      bot.health < 18 || bot.food < 14 || isNight(bot) || findNearbyHostiles(bot, 16).length ||
      !inv.free || bot.entity.position.distanceTo(death) > 64 || isBlocked(area, death)) return null;
  const distance = bot.entity.position.distanceTo(death);
  if (distance > 4) {
    death.attempts++;
    return travel("Approach the last death site", death, 3);
  }
  const drop = Object.values(bot.entities).find(e => e.name === "item" && e.position.distanceTo(death) < 6);
  if (drop) return travel("Collect dropped gear", drop.position, 0);
  death.done = true;
  return null;
}

function branch(ctx) {
  const { state, core, area, bot } = ctx;
  for (const [name, dx, dz] of [["mine_branch_alpha", 10, 0], ["mine_branch_beta", 0, 10]]) {
    if (state.waypoints[name]) continue;
    const pos = point({ x: core.x + dx, y: core.y, z: core.z + dz });
    if (isBlocked(area, pos)) return tunnelStep(bot, area, Math.floor(core.y), pos);
    return {
      summary: "Survey " + name,
      actions: [...travel("Survey", pos, 2).actions, ...mark(name).actions]
    };
  }
  return null;
}

function surveyNext(ctx) {
  const { bot, area, home, shop, inv, cave, underground } = ctx;
  if (cave && underground && shop.hasPick && inv.items.torch > 0) {
    const next = tunnelStep(bot, area, Math.max(bot.game.minY + 12, Math.floor(home.y) - 6));
    if (next) return next;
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
    if (shop.stonePick && inv.items.torch > 4 && (inv.items.cobblestone ?? 0) >= 2 &&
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
  const { bot, area, home, inv, shop, cave, policy, underground, core, depth, survey, state } = ctx;
  const choose = (...args) => select(ctx, ...args);
  const done = (id, label) => complete(area, id, label);
  const foodTarget = cave ? policy.minFoodReserve ?? 8 : 6;
  const torchTarget = cave ? policy.minTorchReserve ?? 32 : 12;
  const ironTarget = cave ? policy.minIronReserve ?? 12 : 4;
  const fuelTarget = cave ? policy.minCoalReserve ?? 12 : 4;
  const equipment = nextEquipmentUpgrade(bot);
  if (equipment) return choose("equip", "Equip gear", "Better protection is available.", plan("Equip " + equipment.item, equipment));
  const recovery = recover(ctx);
  if (recovery) return choose("recover", "Recover gear", "Recent death in daylight.", recovery);
  const storage = stash(ctx);
  if (storage) return choose("storage", "Organize supplies", "Keep room for drops.", storage);
  if (bot.entity.position.distanceTo(home) > 55) return goHome(ctx, "Reached the exploration boundary.");
  if (cave && core && !underground) {
    area.surfaceSince ??= Date.now();
    if (Date.now() - area.surfaceSince >= (policy.maxSurfaceMinutesPerTrip ?? 6) * 60000) {
      return goHome(ctx, "Surface trip time limit.");
    }
  } else area.surfaceSince = null;
  const garden = tendGarden(ctx, inv.food < foodTarget && bot.food > 6);
  if (garden) return choose("garden", "Grow food", "Maintain a renewable food supply.", garden);
  if (inv.food >= foodTarget) done("food", "Stock food");
  else {
    const food = shop.food();
    if (food) return choose("food", "Stock food", "Low food reserve.", food);
    if (bot.food <= 6 && !inv.food) return choose("forage", "Find food", "Hunger is critical.", surveyNext(ctx));
  }

  if (shop.furnace?.batch && (Date.now() >= shop.furnace.batch.checkAt || shop.furnace.batch.needsFuel)) {
    const collect = shop.smelt();
    if (collect) return choose("smelt", "Tend furnace", "Check fuel and collect output.", collect);
  }
  const stage = state.personality.stage;
  if (stage === "CD-2" && shop.stonePick) {
    const route = branch(ctx);
    if (route) return choose("branches", "Map mine branches", "Establish two return routes.", route);
  }
  if (stage === "CD-3" && !shop.count("shield") && !inv.equipment["off-hand"]) {
    const shield = shop.make("shield");
    if (shield) return choose("shield", "Craft shield", "Protect the mining route.", shield);
  }

  if (shop.hasPick) done("pick", "Obtain a pickaxe");
  else {
    const tool = shop.make("wooden_pickaxe");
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
    const step = tunnelStep(bot, area, depth);
    if (step) return choose("descend", "Establish underground base", "Find lower ground.", step);
  }
  if (cave && core && underground && shop.count("torch") > 0 && isDark(bot) &&
      Date.now() - (area.lastLightAt ?? 0) > 30000 && bot.blockAt?.(bot.entity.position)?.light < 6) {
    return choose("illuminate", "Light the tunnel", "Keep a lit route home.",
      plan("Place a route torch", { type: "place_block", block: "torch" }));
  }
  if (shop.stonePick) done("stone", "Reach stone tools");
  else if (shop.hasPick) {
    const stone = shop.make("stone_pickaxe");
    if (stone) return choose("stone", "Reach stone tools", "Unlock iron ore.", stone);
    if (!cave && bot.entity.position.y > home.y - 4 && bot.entity.position.distanceTo(home) < 14) {
      // If no stone is exposed, start a shallow staircase away from the camp.
      const quarry = point({ x: home.x + 5, y: home.y, z: home.z });
      const step = bot.entity.position.distanceTo(home) < 3 && !isBlocked(area, quarry)
        ? travel("Find a quarry site", quarry, 1)
        : tunnelStep(bot, area, Math.floor(home.y) - 4);
      if (step) return choose("stone", "Reach stone tools", "Look below the topsoil.", step);
    }
  }
  if (shop.chest) done("chest", "Install storage");
  else if (!area.chests.length && shop.hasPick) {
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
    const lights = shop.make("torch");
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
    const site = findSite(bot, home);
    if (site) builds.unshift(shelterAt(site));
    else area.siteCheckAt = Date.now() + 120000;
  }
  for (const structure of builds) {
    if (structure.status === "complete" && bot.entity.position.distanceTo(structure) > 16) continue;
    const next = workOnStructure(ctx, structure);
    if (next) return choose(structure.id, structure.label, "Maintain a usable base and lit routes.", next);
  }

  if (shop.stonePick) {
    const armor = [["off-hand", "shield"], ["torso", "iron_chestplate"], ["legs", "iron_leggings"],
      ["head", "iron_helmet"], ["feet", "iron_boots"]];
    for (const [slot, item] of armor) {
      if (inv.equipment[slot] || shop.count(item)) {
        done(item, "Equip " + item);
        continue;
      }
      const next = shop.make(item);
      if (next) return choose(item, "Craft " + item, "Improve defenses.", next);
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
  const expand = tendGarden(ctx, true);
  if (expand) return choose("garden", "Grow food", "Plant crops beside water.", expand);
  if (shop.stonePick && !shop.has(["stone_axe", "iron_axe", "diamond_axe", "netherite_axe"])) {
    const axe = shop.make("stone_axe");
    if (axe) return choose("axe", "Craft an axe", "Speed up future wood trips.", axe);
  } else if (shop.stonePick) done("axe", "Craft an axe");
  if (shop.ironPick && !shop.has(["diamond_pickaxe", "netherite_pickaxe"])) {
    const next = shop.count("diamond") >= 3 ? shop.make("diamond_pickaxe") : survey.mine(DIAMOND);
    if (next) return choose("diamond", "Reach diamond tools", "Upgrade the mining kit.", next);
  } else if (shop.ironPick) done("diamond", "Reach diamond tools");

  if (cave && core && underground && inv.food < foodTarget && !isNight(bot) &&
      state.waypoints.surface_entry_main && Date.now() >= (area.nextForageAt ?? 0)) {
    area.nextForageAt = Date.now() + 180000;
    return choose("forage", "Restock food", "Visit the surface during daylight.",
      plan("Use the main exit", { type: "goto_waypoint", name: "surface_entry_main", radius: 2 }));
  }
  if (cave && core && !underground) return goHome(ctx, "Finish the surface trip.");
  const expedition = surveyNext(ctx);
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
  const depth = cave ? policy.undergroundBaseDepthTarget ?? 56 : 56;
  const underground = bot.entity.position.y <= depth;
  const here = dimensionOf(bot);
  const waypoint = name => state.waypoints[name]?.dimension === here ? state.waypoints[name] : null;
  const core = waypoint("home_core");
  const homeName = cave ? (core || underground ? "home_core" : "surface_entry_main") : "home";
  const home = waypoint(homeName) ?? area.anchor;
  const ctx = { bot, state, area, inv, cave, policy, depth, underground, core, home };
  reconcileStations(bot, area);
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
  if (urgent) return urgent;
  const next = chooseProject(ctx);
  const retry = cooldown(area, next);
  if (!retry) return next;
  const wait = plan("Retry later after " + retry.reason, { type: "wait", ms: 500 });
  const alternate = ["NO_PATH", "PLACEMENT_FAILED", "NO_RECIPE"].includes(retry.reason)
    ? surveyNext(ctx) : wait;
  const fallback = cooldown(area, alternate) ? wait : alternate;
  area.current.next = fallback.summary;
  return { ...fallback, objective: next.objective };
}
