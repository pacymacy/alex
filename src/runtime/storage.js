import { disposable } from "../minecraft/inventory.js";
import { point } from "./memory.js";
import { complete, isBlocked } from "./objectives.js";
import { plan } from "./resources.js";

const reserve = {
  cobblestone: 64, cobbled_deepslate: 64, stone: 32, dirt: 16, granite: 8, andesite: 8,
  diorite: 8, gravel: 8, coal: 24, redstone: 8, lapis_lazuli: 8, copper_ingot: 8,
  raw_copper: 8, gold_ingot: 8, diamond: 3, iron_ingot: 16, bone: 8, string: 8,
  rotten_flesh: 0, spider_eye: 0, wheat_seeds: 8, flint: 4
};

export function stash(ctx) {
  const { shop, inv, area, bot } = ctx;
  const usable = area.chests.filter(c => !c.merged && !isBlocked(area, c));
  const surplus = Object.entries(inv.items).filter(([name, count]) => count > reserve[name])
    .sort(([a, x], [b, y]) => y - reserve[b] - (x - reserve[a]));
  if (inv.free <= 4 || shop.nearHome) {
    const stale = usable.find(c => !c.checkedAt || Date.now() - c.checkedAt > 300000);
    if (stale) return plan("Check stored supplies", { type: "inspect_chest", position: point(stale) });
    for (const [item, count] of surplus) {
      const excess = count - reserve[item];
      if (excess < (inv.free <= 4 ? 1 : 16)) continue;
      const chest = usable.find(c => c.space?.[item] >= excess) ??
        usable.find(c => c.free !== 0) ?? usable.find(c => c.space?.[item] > 0);
      if (!chest) continue;
      const amount = chest.free === 0 ? Math.min(excess, chest.space[item]) : excess;
      return plan("Store spare " + item, { type: "store_items", position: point(chest), item, count: amount });
    }
  }
  if (inv.free > 4 || !surplus.length) return null;
  // Only expand after checking all existing chests. A failed route does
  // not mean that storage is full. Leave space to craft before slots run out.
  if (area.chests.length < 4 && (usable.length || inv.items.chest) &&
      area.chests.every(c => c.merged || (usable.includes(c) && c.free === 0)) &&
      (inv.items.chest || inv.free > 0)) return shop.setup("chest");
  if (area.chests.length) return null;
  if (inv.free <= 2 && bot.inventory.items().some(i => disposable(i, inv.items))) {
    return plan("Emergency inventory cleanup", { type: "drop_items", minFreeSlots: 4 });
  }
  return null;
}

// Leave a pickaxe, lights and food at base. A deposit must leave enough in
// the pack for the next expedition. Replenish the cache after a withdrawal.
function availableAtBase(area, item) {
  return area.chests.reduce((total, c) =>
    c.checkedAt && !c.merged && !isBlocked(area, c) ? total + (c.items[item] ?? 0) : total, 0);
}

export function hasRecoveryKit(area) {
  return availableAtBase(area, "stone_pickaxe") >= 1 && availableAtBase(area, "torch") >= 8 &&
    availableAtBase(area, "bread") >= 3;
}

export function packRecoveryKit(ctx, foodTarget, torchTarget) {
  const { shop, area, inv } = ctx;
  if (!shop.ironPick || !shop.chest || inv.free < 2) return null;
  const chest = area.chests.find(c => !c.merged && !isBlocked(area, c) && c.checkedAt && c.free !== 0);
  if (!chest) return null;
  const stored = name => availableAtBase(area, name);
  function put(item, count) {
    return plan("Save emergency " + item, { type: "store_items", position: point(chest), item, count });
  }
  if (!stored("stone_pickaxe")) {
    if (shop.count("stone_pickaxe")) return put("stone_pickaxe", 1);
    const pick = shop.make("stone_pickaxe", { useStored: false });
    if (pick) return pick;
  }
  const lights = 8 - stored("torch");
  if (lights > 0) {
    if (shop.count("torch") >= torchTarget + lights) return put("torch", lights);
    const torches = shop.make("torch", { useStored: false });
    if (torches) return torches;
  }
  const bread = 3 - stored("bread");
  if (bread > 0) {
    if (shop.count("bread") >= bread && inv.food >= foodTarget + bread) return put("bread", bread);
    if (shop.count("wheat") >= 3 || shop.count("hay_block") || ctx.survey.find(["hay_block"], 20)) {
      return shop.food(bread, false);
    }
  }
  if (lights <= 0 && bread <= 0 && stored("stone_pickaxe")) complete(area, "kit", "Prepare a recovery kit");
  return null;
}
