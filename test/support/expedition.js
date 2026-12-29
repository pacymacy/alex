import { Vec3 } from "vec3";
import { rememberStation } from "../../src/runtime/memory.js";
import { shelterAt } from "../../src/runtime/builds.js";

export const kit = { stone_pickaxe: 1, torch: 8, bread: 3 };
export const supplies = {
  iron_pickaxe: 1, stone_pickaxe: 1, stone_axe: 1, oak_planks: 12, stick: 8, bread: 10,
  torch: 32, coal: 8, iron_ingot: 4, iron_helmet: 1, iron_chestplate: 1, iron_leggings: 1,
  iron_boots: 1, shield: 1
};

// Start with Alex's normal base, equipment and survey work already in place.
// The only nearby diamonds are enclosed in solid rock far below the camp.
export function expeditionCamp(area, waypoints, put, vein = true) {
  waypoints.home = { x: 8, y: 64, z: 8, dimension: "overworld" };
  for (const [x, z, name] of [[6, 8, "crafting_table"], [7, 9, "furnace"], [8, 10, "chest"]]) {
    const pos = new Vec3(x, 64, z);
    put(pos, name);
    rememberStation(area, name, pos);
  }
  Object.assign(area.chests[0], { checkedAt: Date.now(), items: { ...kit } });
  area.sectors = Object.fromEntries(Array.from({ length: 24 }, (_, i) => [i, { x: i, y: 64, z: 0, at: Date.now() }]));
  const hut = shelterAt(new Vec3(8, 64, 3));
  for (const block of hut.blocks) {
    block.name ??= "cobblestone";
    put(block, block.name);
  }
  hut.gate = { x: 8, y: 64, z: 4, name: "oak_fence_gate", open: false };
  put(hut.gate, hut.gate.name);
  area.structures.push(hut);
  if (vein) {
    for (let y = -40; y <= -38; y++) put(new Vec3(24, y, 7), "deepslate_diamond_ore");
  }
}
