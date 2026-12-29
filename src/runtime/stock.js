import { complete } from "./objectives.js";
import { COAL, DIAMOND, IRON, LOGS } from "./resources.js";

export const STOCK_ITEMS = [
  "cobblestone", "cobbled_deepslate", "coal", "raw_iron", "iron_ingot",
  "diamond", "torch", "stick", "bread", "wheat", ...LOGS
];

export function quantities(area, inv, item) {
  const carried = inv.items[item] ?? 0;
  const stored = area.chests.reduce((sum, chest) => sum + (chest.items[item] ?? 0), 0);
  return { carried, stored, total: carried + stored };
}

export function updateStock(area, inv) {
  const order = area.stock;
  if (!order || order.completedAt) return;
  order.progress = quantities(area, inv, order.item).total;
  if (order.progress < order.count) return;
  order.completedAt = Date.now();
  delete order.waiting;
  complete(area, "stock_" + order.item, "Stock " + order.item.replaceAll("_", " "));
}

export function stockStatus(area, inv) {
  const order = area.stock;
  if (!order) return "No stock target. Try stock torch 32 or stock list.";
  const { carried, stored } = quantities(area, inv, order.item);
  const label = order.completedAt ? "complete" : order.waiting ? "seeking materials" : "active";
  return order.item + " target " + order.count + " (" + label + "). Pack " + carried + ", known chests " + stored + ".";
}

// Owner requests are optional one-shot targets. Count deposited items too,
// so banking a stack does not send Alex to mine the same quantity again.
export function stockAction(ctx) {
  const { area, survey, shop, inv } = ctx;
  const order = area.stock;
  if (!order || order.completedAt || inv.free < 2) return null;
  const { item, count } = order;
  const needed = count - quantities(area, inv, item).total;
  if (needed <= 0) return null;
  if (LOGS.includes(item)) return survey.mine([item], 32);
  switch (item) {
    case "cobblestone":
    case "cobbled_deepslate":
    case "coal":
      if (!shop.hasPick) return shop.make("wooden_pickaxe");
      if (item === "coal") return survey.mine(COAL);
      if (item === "cobblestone") return shop.stone(["stone"]);
      return survey.mine(["deepslate"]);
    case "raw_iron":
      return shop.stonePick ? survey.mine(IRON) : shop.make("stone_pickaxe");
    case "iron_ingot":
      if (!shop.stonePick) return shop.make("stone_pickaxe");
      return shop.iron(count - quantities(area, inv, item).stored, { useStored: false });
    case "diamond":
      return shop.ironPick ? survey.mine(DIAMOND) : shop.make("iron_pickaxe");
    case "stick":
    case "torch":
      return shop.make(item, { useStored: false, needed });
    case "bread":
    case "wheat":
      if (item === "bread" && shop.count("wheat") >= 3) return shop.bake(needed);
      if (shop.count("hay_block")) return shop.craft("wheat", 9);
      return survey.mine(["hay_block"], 20);
    default:
      return null;
  }
}
