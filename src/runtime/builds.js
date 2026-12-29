import { asVec } from "../minecraft/steps.js";
import { isAir } from "../minecraft/placement.js";
import { foundation } from "../minecraft/foundation.js";
import { GRASS } from "../minecraft/farming.js";
import { point, samePoint } from "./memory.js";
import { isBlocked, complete } from "./objectives.js";
import { plan, travel } from "./resources.js";

const MATERIALS = ["cobblestone", "cobbled_deepslate", "blackstone"];

// A 5 x 4 field shelter with a two-high entrance on its south side.
// The first wall course doubles as a step. Finish the back wall, use
// the side ledge to start the roof, then close the remaining upper walls.
export function shelterAt(center) {
  const pos = asVec(point(center));
  const blocks = [];
  for (let y = 0; y <= 2; y++) {
    for (let z = -2; z <= 1; z++) {
      for (let x = -2; x <= 2; x++) {
        const wall = Math.abs(x) === 2 || z === -2 || z === 1;
        if (y < 2 && (!wall || (x === 0 && z === 1))) continue;
        blocks.push({ ...point(pos.offset(x, y, z)), name: null });
      }
    }
  }
  const phase = block => {
    if (block.y === pos.y) return 0;
    if (block.y === pos.y + 2) return 2;
    return block.z === pos.z - 2 ? 1 : 3;
  };
  blocks.sort((a, b) => phase(a) - phase(b));
  blocks.push({ ...point(pos.offset(-1, 0, -1)), name: "torch" });
  return { ...point(pos), id: "shelter", label: "Field shelter", status: "planned", confirmed: 0, blocks };
}

function sitePlants(bot, center) {
  const grass = [];
  for (let z = -2; z <= 2; z++) {
    for (let x = -2; x <= 2; x++) {
      for (let y = 0; y <= 2; y++) {
        const pos = center.offset(x, y, z);
        const block = bot.blockAt(pos);
        if (isAir(block)) continue;
        if (!GRASS.includes(block?.name)) return null;
        if (y === 0) grass.push(point(pos));
      }
    }
  }
  return grass;
}

export function findSite(bot, home, area) {
  const base = asVec(point(home));
  const avoid = area ? [area.quarry?.entrance, area.mine?.entrance, ...(area.garden ?? []), ...(area.grove ?? []),
    ...area.chests, ...area.stations, ...area.structures].filter(Boolean) : [];
  let best;
  for (const r of [4, 6, 8, 10]) {
    for (const [x, z] of [[0, -r], [r, 0], [-r, 0], [0, r], [r, -r], [-r, -r], [r, r], [-r, r]]) {
      if (avoid.some(p => Math.abs(p.x - base.x - x) <= 2 && Math.abs(p.z - base.z - z) <= 2)) continue;
      for (const y of [0, 1, -1, 2, -2]) {
        const center = base.offset(x, y, z);
        const { holes } = foundation(bot, center);
        if (!holes) continue;
        const plants = sitePlants(bot, center);
        if (!plants) continue;
        const cost = plants.length + holes.length * 3;
        if (!cost) return center;
        if (!best || cost < best.cost) best = { center, cost };
      }
    }
  }
  return best?.center ?? null;
}

export function planShelter(bot, site) {
  const shelter = shelterAt(site);
  const { holes } = foundation(bot, site);
  if (holes) shelter.blocks.unshift(...holes);
  const plants = sitePlants(bot, asVec(site));
  if (plants?.length) shelter.clearing = plants;
  return shelter;
}

export function inspectStructure(bot, structure) {
  let confirmed = 0;
  let unknown = 0;
  let occupied = 0;
  const missing = [];
  if (structure.id === "shelter") {
    const floor = foundation(bot, structure);
    if (floor.unknown) unknown++;
    else if (floor.unsafe) occupied++;
    else {
      const repairs = floor.holes.filter(pos => !structure.blocks.some(b => samePoint(b, pos)));
      // Check for new holes even when the walls and roof remain intact.
      if (repairs.length) structure.blocks.unshift(...repairs);
    }
  }
  for (const target of structure.blocks) {
    const block = bot.blockAt(asVec(target));
    if (!block) {
      unknown++;
      continue;
    }
    target.confirmed = Boolean(target.name && block.name === target.name);
    if (target.confirmed) confirmed++;
    else if (isAir(block)) missing.push(target);
    else occupied++;
  }
  if (!unknown) {
    structure.confirmed = confirmed;
    if (occupied) structure.status = "obstructed";
    else if (structure.clearing?.length) structure.status = "preparing";
    else if (!missing.length) structure.status = "complete";
    else structure.status = structure.completedAt ? "repair" : "building";
    if (structure.status === "complete") structure.completedAt ??= Date.now();
  }
  return { missing, occupied, unknown };
}

export function workOnStructure(ctx, structure) {
  const { bot, area, inv, survey, shop } = ctx;
  const { missing, occupied, unknown } = inspectStructure(bot, structure);
  if (unknown) return travel("Inspect " + structure.label, structure, 3);
  if (structure.clearing?.length) {
    const plants = sitePlants(bot, asVec(structure));
    if (!plants) {
      structure.status = "obstructed";
      return null;
    }
    if (plants.length) {
      const next = plants.find(p => !isBlocked(area, p));
      return next ? plan("Clear grass from the shelter site", { type: "gather_seeds", position: next }) : null;
    }
    delete structure.clearing;
  }
  if (!missing.length && !occupied) {
    complete(area, structure.id, structure.label);
    return null;
  }
  if (occupied) return null; // Never clear someone else's blocks.
  const floor = missing.some(p => p.foundation);
  const next = missing.find(p => (!floor || p.foundation) && !isBlocked(area, p));
  if (!next) return null;
  const materials = MATERIALS.concat(Object.keys(inv.items).filter(k => k.endsWith("_planks")));
  // Gather a batch before travelling back. A fixed target prevents one
  // extra quarry trip after every placement.
  const available = materials.reduce((sum, item) => sum + shop.count(item), 0);
  if (!available && !next.name) {
    structure.batchTarget = Math.min(16, missing.filter(p => !p.name).length);
  }
  if (structure.batchTarget > available && !next.name && inv.free > 1) {
    const supplies = shop.retrieve(MATERIALS, structure.batchTarget - available) ??
      shop.stone();
    if (supplies) return supplies;
  }
  structure.batchTarget = 0;
  const preferred = materials.sort((a, b) => shop.count(b) - shop.count(a))[0];
  if ((!next.name || (next.name !== "torch" && !shop.count(next.name))) && shop.count(preferred)) {
    // A damaged wall may have used stone that is no longer available.
    // Keep an exact record of the replacement material for future inspections.
    next.name = preferred;
  }
  if (!next.name || !shop.count(next.name)) {
    if (next.name === "torch") return shop.make("torch");
    if (next.name?.endsWith("_planks")) {
      const kind = next.name.slice(0, -7);
      const log = kind + (["crimson", "warped"].includes(kind) ? "_stem" : "_log");
      return shop.count(log) ? shop.craft(next.name, 4) :
        shop.retrieve([next.name], 1) ?? survey.mine([log]) ?? shop.stone() ?? shop.planks(4);
    }
    return shop.retrieve(MATERIALS, Math.min(16, missing.length)) ?? shop.stone() ?? shop.planks(8);
  }
  const part = next.foundation ? "foundation" : structure.label;
  return plan(`${structure.status === "repair" ? "Repair" : "Build"} ${part} ${structure.confirmed}/${structure.blocks.length}`, {
    type: "place_block", block: next.name, position: point(next), ...(next.foundation ? { floorOnly: true } : {})
  });
}

export function beaconAt(center, number) {
  const pos = asVec(point(center));
  // The top face has to be below eye level on flat ground. A two-block
  // pillar leaves no legal angle for the torch without extra scaffolding.
  const blocks = [0, 1].map(y => ({ ...point(pos.offset(0, y, 0)), name: y === 1 ? "torch" : null }));
  return { ...point(pos), id: "beacon_" + number, label: "Trail light " + number, status: "planned", confirmed: 0, blocks };
}
