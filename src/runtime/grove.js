import { droppedItem } from "../minecraft/drops.js";
import { digRisk } from "../minecraft/mining.js";
import { asVec } from "../minecraft/steps.js";
import { isAir } from "../minecraft/placement.js";
import { isBlocked } from "./objectives.js";
import { point } from "./memory.js";

const SOILS = ["grass_block", "dirt", "podzol", "coarse_dirt", "rooted_dirt", "moss_block"];
const TREES = ["oak", "spruce", "birch", "jungle", "acacia", "cherry"];

// Replant only at an actual ground-level trunk with foliage above it.
// Two-by-two trees and mangrove propagules need separate growing conditions.
export function saplingFor(bot, block) {
  const tree = TREES.find(name => block.name === name + "_log");
  if (!tree || !SOILS.includes(bot.blockAt(block.position.offset(0, -1, 0))?.name)) return;
  for (const [x, z] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    if (bot.blockAt(block.position.offset(x, 0, z))?.name === block.name) return;
  }
  for (let y = 1; y <= 9; y++) {
    const next = bot.blockAt(block.position.offset(0, y, 0));
    if (next?.name === tree + "_leaves") return tree + "_sapling";
    if (next?.name !== block.name) return;
  }
}

// A stump alone won't drop saplings. Finish the reachable part of the
// original column while it still matches the trunk and canopy we saw.
function remainingLog(bot, area, plot) {
  if (Date.now() - plot.cutAt > 90000) return;
  const base = asVec(plot);
  let log;
  for (let y = 1; y <= 9; y++) {
    const block = bot.blockAt(base.offset(0, y, 0));
    if (!log && isAir(block)) continue;
    if (block?.name === plot.log) {
      log ??= block;
      if (log.position.y > base.y + 5 || isBlocked(area, log.position) || digRisk(bot, log.position, area)) return;
    } else {
      if (block?.name === plot.sapling.replace("_sapling", "_leaves")) return log;
      return;
    }
  }
}

export function tendGrove(ctx) {
  const { bot, area, inv, home } = ctx;
  if (!area.grove?.length) return null;
  let next = null;
  for (const plot of area.grove) {
    const pos = asVec(plot);
    const trunk = bot.blockAt(pos);
    if (!trunk) continue;
    if (trunk.name === plot.log) {
      plot.status = "grown";
      continue;
    }
    if (trunk.name === plot.sapling) {
      plot.status = "growing";
      continue;
    }
    if (!isAir(trunk) || !SOILS.includes(bot.blockAt(pos.offset(0, -1, 0))?.name)) {
      plot.status = "occupied";
      continue;
    }
    plot.status = "cut";
    if (next || pos.distanceTo(bot.entity.position) > 14 || isBlocked(area, pos)) continue;
    if (inv.free && Date.now() - plot.cutAt < 300000) {
      for (const entity of Object.values(bot.entities)) {
        const name = droppedItem(entity)?.name;
        if (![plot.sapling, "apple"].includes(name) || entity.position.distanceTo(pos) > 4 ||
            isBlocked(area, point(entity.position))) continue;
        return { summary: "Collect " + name + " near the cut trunk", actions: [{
          type: "collect_drop", item: name, entityId: entity.id, position: point(entity.position), tree: point(plot)
        }] };
      }
    }
    const log = inv.free && remainingLog(bot, area, plot);
    if (log) return { summary: "Finish the " + log.name + " trunk", actions: [{
      type: "mine_block", block: log.name, position: point(log.position), timeoutMs: 12000
    }] };
    if (!inv.items[plot.sapling] || pos.distanceTo(home) < 5 ||
        area.structures.some(s => pos.distanceTo(s) < 5) ||
        [area.mine, area.quarry].some(site => site && pos.distanceTo(site.entrance) < 4)) continue;
    if (Array.from({ length: 5 }, (_, i) => bot.blockAt(pos.offset(0, i + 1, 0))).some(b =>
      !isAir(b) && !b?.name.endsWith("_leaves"))) continue;
    next = { summary: "Replant " + plot.sapling, actions: [{
      type: "place_block", block: plot.sapling, sapling: plot.sapling, position: point(plot)
    }] };
  }
  return next;
}
