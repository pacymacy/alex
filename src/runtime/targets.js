import { isFood } from "../minecraft/survival.js";
import { isBlocked } from "./objectives.js";

export const KIT = { stone_pickaxe: 1, torch: 8, bread: 3 };

// Keep the planner, chat and the saved journal on the same thresholds.
export function reserveTargets(personality) {
  if (personality?.active !== "cave_dweller") return { food: 6, torch: 12, iron: 4, fuel: 4 };
  const policy = personality.policy ?? {};
  return {
    food: policy.minFoodReserve ?? 8, torch: policy.minTorchReserve ?? 32,
    iron: policy.minIronReserve ?? 12, fuel: policy.minCoalReserve ?? 12
  };
}

export function availableAtBase(area, item) {
  return area.chests.reduce((total, c) =>
    c.checkedAt && !c.merged && !isBlocked(area, c) ? total + (c.items[item] ?? 0) : total, 0);
}

export function supplyReport(bot, state, inv) {
  const { area, personality } = state;
  const goals = reserveTargets(personality);
  const stored = name => availableAtBase(area, name);
  const food = new Set(area.chests.flatMap(c => Object.keys(c.items)).filter(name => isFood(bot, name)));
  const storedFood = [...food].reduce((n, item) => n + stored(item), 0);
  const target = (label, have, need, base) => ({ label, have, need, ...(base === undefined ? {} : { base }) });
  const pack = [
    target("Food", inv.food, goals.food, storedFood),
    target("Torches", inv.items.torch ?? 0, goals.torch, stored("torch")),
    target("Iron ingots", inv.items.iron_ingot ?? 0, goals.iron, stored("iron_ingot")),
    target("Coal or charcoal", (inv.items.coal ?? 0) + (inv.items.charcoal ?? 0), goals.fuel,
      stored("coal") + stored("charcoal"))
  ];
  const kit = [
    target("Spare pickaxe", stored("stone_pickaxe"), KIT.stone_pickaxe),
    target("Spare torches", stored("torch"), KIT.torch),
    target("Spare bread", stored("bread"), KIT.bread)
  ];
  const armor = ["head", "torso", "legs", "feet"].filter(slot =>
    /^(iron|diamond|netherite)_/.test(inv.equipment[slot]?.name)).length;
  const tools = [
    target("Iron pick or better", Number(["iron", "diamond", "netherite"].some(t => inv.items[t + "_pickaxe"])), 1),
    target("Iron armor or better", armor, 4),
    target("Shield or totem", Number(["shield", "totem_of_undying"].includes(inv.equipment["off-hand"]?.name)), 1),
    target("Diamond pick or better", Number(Boolean(inv.items.diamond_pickaxe || inv.items.netherite_pickaxe)), 1)
  ];
  const station = name => Number(area.stations.some(s => s.name === name));
  const home = [
    target("Crafting table", station("crafting_table"), 1),
    target("Furnace", station("furnace"), 1),
    target("Single chest", Number(area.chests.some(c => !c.merged)), 1)
  ];
  if (personality.active === "cave_dweller") {
    home.push(target("Workshop space", Number(area.cave?.room?.status === "clear"), 1),
      target("Mapped branches", Object.values(area.cave?.branches ?? {}).filter(b => b.status === "complete").length, 2));
  } else {
    const hut = area.structures.find(s => s.id === "shelter");
    home.push(target("Shelter blocks", hut?.confirmed ?? 0, hut?.blocks.length ?? 47),
      target("Shelter gate", Number(Boolean(hut?.gate)), 1),
      target("Trail lights", area.structures.filter(s => s.id.startsWith("beacon_") && s.status === "complete").length, 5),
      target("Sectors mapped", Object.keys(area.sectors ?? {}).length, 24));
  }
  return { profile: personality.active, pack, tools, kit, home };
}

export function missingGoals(report) {
  const entries = [...report.pack, ...report.home, ...report.tools, ...report.kit]
    .filter(row => row.have < row.need).map(row =>
      row.label + " " + row.have + "/" + row.need + (row.base ? " (" + row.base + " stored)" : ""));
  return entries.length ? entries : ["All tracked targets met. Monitoring supplies and repairs."];
}
