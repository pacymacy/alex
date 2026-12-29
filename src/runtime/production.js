import { clearWorkshopSite, forage } from "./garden.js";
import { quarryStone } from "./quarry.js";
import { isFood } from "../minecraft/survival.js";
import { SMELTS } from "../minecraft/workshop.js";
import { isBlocked } from "./objectives.js";
import { point } from "./memory.js";
import { WOODS, LOGS, COAL, IRON, STONE, plan, travel, nearestKnown } from "./resources.js";

const COBBLE = ["cobblestone", "cobbled_deepslate", "blackstone"];
const FUEL = ["coal", "charcoal"];
const ORES = ["raw_iron", ...IRON];
const PLANKS = WOODS.map(w => w.plank);
const RECIPES = {
  crafting_table: { planks: 4 },
  stick: { planks: 2 },
  wooden_hoe: { planks: 2, stick: 2 },
  wooden_pickaxe: { planks: 3, stick: 2 },
  stone_pickaxe: { cobble: 3, stick: 2 },
  stone_axe: { cobble: 3, stick: 2 },
  stone_sword: { cobble: 2, stick: 1 },
  furnace: { cobble: 8 },
  chest: { planks: 8 },
  torch: { fuel: 1, stick: 1 },
  shield: { planks: 6, iron_ingot: 1 },
  shears: { iron_ingot: 2 },
  iron_pickaxe: { stick: 2, iron_ingot: 3 },
  iron_sword: { stick: 1, iron_ingot: 2 },
  iron_boots: { iron_ingot: 4 },
  iron_leggings: { iron_ingot: 7 },
  iron_chestplate: { iron_ingot: 8 },
  iron_helmet: { iron_ingot: 5 },
  diamond_pickaxe: { stick: 2, diamond: 3 }
};
const HAND = new Set(["crafting_table", "stick", "torch", "wheat", "bone_meal", "shears", ...PLANKS]);

export function production(ctx) {
  const { bot, area, inv, survey, home } = ctx;
  const counts = inv.items;
  const count = key => counts[key] ?? 0;
  const has = (names, qty = 1) => names.some(name => count(name) >= qty);
  const local = pos => !ctx.cave || !ctx.core || !area.cave ||
    Math.hypot(pos.x - ctx.core.x, pos.y - ctx.core.y, pos.z - ctx.core.z) < 5;
  const station = name => nearestKnown(bot, area.stations, s => s.name === name && local(s) && !isBlocked(area, s));
  const table = station("crafting_table");
  const furnace = station("furnace");
  const chest = nearestKnown(bot, area.chests, c => local(c) && !c.merged && !isBlocked(area, c));
  const nearHome = bot.entity.position.distanceTo(home) < 6;
  const hasPick = Object.keys(counts).some(name => name.endsWith("_pickaxe") && !name.startsWith("golden_"));
  const stonePick = has(["stone_pickaxe", "iron_pickaxe", "diamond_pickaxe", "netherite_pickaxe"]);
  const ironPick = has(["iron_pickaxe", "diamond_pickaxe", "netherite_pickaxe"]);

  function stone(names = STONE) {
    if (!hasPick) return make("wooden_pickaxe");
    if (area.quarry && !["blocked", "finished"].includes(area.quarry.status)) return quarryStone(ctx);
    return survey.mine(names, 18) ?? quarryStone(ctx);
  }

  function retrieve(names, qty = 1) {
    if (!inv.free) return null;
    const source = nearestKnown(bot, area.chests, c => !c.merged && !isBlocked(area, c) && names.some(name => c.items[name] > 0));
    if (!source) return null;
    const item = names.find(name => source.items[name] > 0);
    return plan("Fetch stored " + item, {
      type: "retrieve_items", position: point(source), item, count: Math.min(qty, source.items[item])
    });
  }

  function craft(item, amount = 1) {
    if (!HAND.has(item) && !table && !count("crafting_table")) return make("crafting_table");
    if (!HAND.has(item) && !table) {
      if (!nearHome) return travel("Install the crafting table near home", home);
      const clearing = clearWorkshopSite(ctx, "crafting_table");
      if (clearing) return clearing;
    }
    return plan("Craft " + item, {
      type: "craft_item", item, count: amount,
      ...(!HAND.has(item) && table ? { table: point(table) } : {})
    });
  }

  function planks(qty) {
    const stored = retrieve(PLANKS, qty);
    if (stored) return stored;
    const best = WOODS.filter(w => count(w.log)).sort((a, b) =>
      count(b.plank) + count(b.log) * 4 - count(a.plank) - count(a.log) * 4
    )[0];
    if (best) return craft(best.plank, Math.min(4 * count(best.log), Math.max(1, qty - count(best.plank))));
    return retrieve(LOGS, Math.ceil(qty / 4)) ?? survey.mine(LOGS, 32);
  }

  function make(item, { useStored = true, needed = 1 } = {}) {
    const stored = useStored && retrieve([item], item === "stick" || item === "torch" ? 4 : 1);
    if (stored) return stored;
    const recipe = RECIPES[item];
    if (!recipe) return null;
    // Mineflayer enumerates one recipe per wood or stone variant. Do not mix
    // incompatible stacks just because the aggregate count looks sufficient.
    for (const [ingredient, qty] of Object.entries(recipe)) {
      switch (ingredient) {
        case "planks":
          if (!has(PLANKS, qty)) return planks(qty);
          break;
        case "cobble":
          if (!has(COBBLE, qty)) {
            return retrieve(COBBLE, qty) ?? stone();
          }
          break;
        case "fuel":
          if (!has(FUEL)) return fuel();
          break;
        case "iron_ingot":
          if (count("iron_ingot") < qty) return iron(qty);
          break;
        default:
          if (count(ingredient) < qty) return make(ingredient);
      }
    }
    if (item === "torch" || item === "stick") {
      // Mineflayer repeats the same recipe for a whole batch. Coal and
      // charcoal (or planks of different species) cannot be pooled here.
      const available = item === "torch"
        ? Math.min(count("stick"), Math.max(...FUEL.map(count)))
        : Math.floor(Math.max(...PLANKS.map(count)) / 2);
      return craft(item, 4 * Math.min(3, available, Math.max(1, Math.ceil(needed / 4))));
    }
    return craft(item);
  }

  function setup(item) {
    if (!count(item)) return make(item);
    if (!nearHome) return travel("Return to the workshop", home);
    return clearWorkshopSite(ctx, item) ?? plan("Install " + item, { type: "place_block", block: item });
  }

  function fuel() {
    const source = retrieve(FUEL, 4) ?? (hasPick ? survey.mine(COAL, 24) : make("wooden_pickaxe"));
    if (source || !furnace || furnace.batch) return source;
    // In forest starts coal may be sealed underground. Make charcoal with
    // planks, leaving stems and other non-flammable wood alone.
    const logs = LOGS.filter(name => name.endsWith("_log"));
    const wood = PLANKS.filter(name => !/^(crimson|warped)_/.test(name));
    const input = logs.find(name => count(name));
    if (!input) return retrieve(logs, 4) ?? survey.mine(logs, 28);
    if (!has(wood)) return planks(4);
    return plan("Make charcoal from " + input, { type: "smelt", item: input, position: point(furnace) });
  }

  function smelt(item) {
    if (!furnace) return setup("furnace");
    const batch = furnace.batch;
    if (batch && batch.checkAt > Date.now() && !batch.needsFuel) return null;
    if (!batch && !has(FUEL)) return fuel();
    if (batch?.needsFuel && !has(FUEL) && batch.checkAt > Date.now()) return fuel();
    return plan(batch ? "Check furnace output" : "Smelt " + item, {
      type: "smelt", position: point(furnace), item: batch ? undefined : item
    });
  }

  function iron(qty, { useStored = true } = {}) {
    const needed = Math.max(1, qty - count("iron_ingot"));
    const stored = useStored && retrieve(["iron_ingot"], needed);
    if (stored) return stored;
    const ore = ORES.find(i => count(i));
    // Smelting takes time. Work on another objective while enough ore is
    // already cooking, instead of stripping every exposed vein.
    const pending = furnace?.batch;
    if (pending && (ORES.includes(pending.item) ? pending.count : 0) +
        ORES.reduce((n, name) => n + count(name), 0) >= needed) return null;
    if (ore && !pending && (count(ore) >= Math.min(needed, 8) || !survey.find(IRON))) {
      const action = smelt(ore);
      if (action) return action;
    }
    if (!stonePick) return make("stone_pickaxe");
    return retrieve(ORES, 8) ?? survey.mine(IRON);
  }

  function bake(needed) {
    if (count("wheat") >= 3) return craft("bread", Math.min(3, needed, Math.floor(count("wheat") / 3)));
    return null;
  }

  function food(needed = 8, useStored = true) {
    const bread = bake(needed);
    if (bread) return bread;
    if (count("hay_block")) return craft("wheat", 9);
    if (useStored) {
      const stored = retrieve([...new Set(area.chests.flatMap(c => Object.keys(c.items)))].filter(i => isFood(bot, i)), needed);
      if (stored) return stored;
    }
    const cookable = Object.keys(SMELTS).find(i => count(i) && isFood(bot, SMELTS[i]));
    if (cookable && furnace && has(FUEL) && !furnace.batch) return smelt(cookable);
    return forage(ctx) ?? survey.mine(["melon", "hay_block"], 20);
  }

  return { make, setup, craft, fuel, smelt, food, bake, planks, iron, stone, retrieve, count, has,
    hasPick, stonePick, ironPick, table, furnace, chest, nearHome };
}
