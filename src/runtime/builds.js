import { asVec } from "../minecraft/steps.js";
import { isAir, solid } from "../minecraft/placement.js";
import { GRASS } from "../minecraft/farming.js";
import { point } from "./memory.js";
import { isBlocked, complete } from "./objectives.js";
import { plan, travel } from "./resources.js";

const MATERIALS = ["cobblestone", "cobbled_deepslate", "blackstone"];

// A 5 x 4 field shelter with a two-high entrance on its south side.
// Walls first, then the roof from the rim inwards so each block has support.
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
  blocks.push({ ...point(pos.offset(-1, 0, -1)), name: "torch" });
  return { ...point(pos), id: "shelter", label: "Field shelter", status: "planned", confirmed: 0, blocks };
}

function sitePlants(bot, center) {
  const grass = [];
  for (let z = -2; z <= 2; z++) {
    for (let x = -2; x <= 2; x++) {
      const ground = bot.blockAt(center.offset(x, -1, z));
      if (!solid(ground) || /leaves|ice|cactus|magma|campfire|sand$|gravel/.test(ground.name)) return null;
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

export function findSite(bot, home) {
  const base = asVec(point(home));
  let best;
  for (const r of [4, 6, 8, 10]) {
    for (const [x, z] of [[0, -r], [r, 0], [-r, 0], [0, r], [r, -r], [-r, -r], [r, r], [-r, r]]) {
      for (const y of [0, 1, -1, 2, -2]) {
        const center = base.offset(x, y, z);
        const plants = sitePlants(bot, center);
        if (!plants) continue;
        if (!plants.length) return center;
        if (!best || plants.length < best.count) best = { center, count: plants.length };
      }
    }
  }
  return best?.center ?? null;
}

export function planShelter(bot, site) {
  const shelter = shelterAt(site);
  const plants = sitePlants(bot, asVec(site));
  if (plants?.length) shelter.clearing = plants;
  return shelter;
}

export function inspectStructure(bot, structure) {
  let confirmed = 0;
  let unknown = 0;
  let occupied = 0;
  const missing = [];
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
    if (structure.clearing?.length) structure.status = "preparing";
    else if (occupied) structure.status = "obstructed";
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
  const next = missing.find(p => !isBlocked(area, p));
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
      survey.mine(["stone", "deepslate"]);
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
        shop.retrieve([next.name], 1) ?? survey.mine([log]) ?? survey.mine(["stone", "deepslate"]) ?? shop.planks(4);
    }
    return shop.retrieve(MATERIALS, Math.min(16, missing.length)) ?? survey.mine(["stone", "deepslate"]) ?? shop.planks(8);
  }
  return plan(`${structure.status === "repair" ? "Repair" : "Build"} ${structure.label} ${structure.confirmed}/${structure.blocks.length}`, {
    type: "place_block", block: next.name, position: point(next)
  });
}

export function beaconAt(center, number) {
  const pos = asVec(point(center));
  // The top face has to be below eye level on flat ground. A two-block
  // pillar leaves no legal angle for the torch without extra scaffolding.
  const blocks = [0, 1].map(y => ({ ...point(pos.offset(0, y, 0)), name: y === 1 ? "torch" : null }));
  return { ...point(pos), id: "beacon_" + number, label: "Trail light " + number, status: "planned", confirmed: 0, blocks };
}
