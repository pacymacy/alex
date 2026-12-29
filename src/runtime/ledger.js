// Armor and the off-hand leave the pack when equipped. The main hand is
// already in the hotbar, so counting it twice would invent an item gain.
export function carriedItems(snapshot) {
  const items = { ...snapshot?.items };
  for (const [slot, gear] of Object.entries(snapshot?.equipment ?? {})) {
    if (slot !== "hand" && gear) items[gear.name] = (items[gear.name] ?? 0) + gear.count;
  }
  return items;
}

const slots = ["head", "torso", "legs", "feet", "off-hand"];
const canGroup = new Set(["mine_block", "place_block", "craft_item", "plant", "harvest"]);

// Persist observations, never a recipe's predicted output, chat or model text.
// Consecutive identical changes are grouped so one tunnel won't fill the log.
export function logChanges(area, before, after, position, action, result, at = Date.now()) {
  if (!before || !after) return;
  const from = carriedItems(before);
  const to = carriedItems(after);
  const items = {};
  for (const item of new Set([...Object.keys(from), ...Object.keys(to)])) {
    const change = (to[item] ?? 0) - (from[item] ?? 0);
    if (change) items[item] = change;
  }
  const gear = {};
  for (const slot of slots) {
    const previous = before.equipment[slot]?.name ?? null;
    const next = after.equipment[slot]?.name ?? null;
    if (previous !== next) gear[slot] = { previous, next };
  }
  if (!Object.keys(items).length && !Object.keys(gear).length) return;
  const type = /^[a-z_]{1,48}$/.test(action?.type ?? "") ? action.type : "inventory";
  const code = result?.reasonCode ?? "OBSERVED";
  const changes = area.changes ??= [];
  const last = changes[0];
  if (canGroup.has(type) && code === "OK" && last?.type === type && last.code === code &&
      at - last.at < 120000 && !Object.keys(gear).length && !Object.keys(last.gear).length &&
      Object.keys(items).length === Object.keys(last.items).length &&
      Object.entries(items).every(([name, count]) => last.items[name] === count * last.count)) {
    for (const [name, count] of Object.entries(items)) last.items[name] += count;
    Object.assign(last, position, { at, count: last.count + 1 });
    return;
  }
  changes.unshift({ ...position, at, type, code, count: 1, items, gear });
  changes.splice(80);
}

export function changeLines(area, filter = "") {
  const lines = [];
  for (const event of area.changes ?? []) {
    const prefix = event.type + (event.count > 1 ? " x" + event.count : "") +
      (["OK", "OBSERVED"].includes(event.code) ? "" : " " + event.code);
    const location = " @" + [event.x, event.y, event.z].join(",");
    for (const [name, amount] of Object.entries(event.items)) {
      if (!name.includes(filter)) continue;
      lines.push(prefix + " " + (amount > 0 ? "+" : "") + amount + " " + name + location);
    }
    for (const [slot, { previous, next }] of Object.entries(event.gear)) {
      if (filter && !next?.includes(filter) && !previous?.includes(filter)) continue;
      lines.push(slot + " " + (previous ?? "empty") + " > " + (next ?? "empty") + location);
    }
  }
  return lines;
}
