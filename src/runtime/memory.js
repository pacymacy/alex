import fs from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { inventorySnapshot } from "../minecraft/inventory.js";
import { loadWaypoints, sanitizeWaypoints } from "./waypoints.js";
import { carriedItems, logChanges } from "./ledger.js";

const isRecord = value => Boolean(value && typeof value === "object" && !Array.isArray(value));

export function dimensionOf(bot) {
  return bot.game?.dimension ?? "unknown";
}

export function point(position) {
  return { x: Math.floor(position.x), y: Math.floor(position.y), z: Math.floor(position.z) };
}

export function samePoint(a, b) {
  return a && b && a.x === b.x && a.y === b.y && a.z === b.z;
}

// A joined chest may now contain another player's items. Clear our ledger
// and leave both halves alone until the block itself reports "single".
export function markMerged(chest) {
  chest.merged = true;
  chest.checkedAt = null;
  chest.items = {};
  delete chest.free;
  delete chest.space;
}

export function newDimension() {
  return {
    stations: [], chests: [], structures: [], garden: [], grove: [], resources: [], blocked: [],
    current: null, history: [], milestones: {}, lastDeath: null
  };
}

export function worldPath(config, directory = "data") {
  const { host, port, username } = config.minecraft;
  // A custom id can follow a LAN save across changing ports.
  const key = JSON.stringify([username, config.worldId || [host.toLowerCase(), port]]);
  return path.join(directory, "worlds", createHash("sha256").update(key).digest("hex").slice(0, 32) + ".json");
}

async function atomicWrite(file, json) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temp = file + "." + randomUUID() + ".tmp";
  try {
    await fs.writeFile(temp, json, { mode: 0o600, flush: true });
    await fs.rename(temp, file);
  } finally {
    await fs.rm(temp, { force: true });
  }
}

const validPosition = pos => isRecord(pos) && [pos.x, pos.y, pos.z].every(Number.isFinite);
const validName = name => typeof name === "string" && /^[a-z0-9_]{1,80}$/.test(name);
const validCounts = counts => isRecord(counts) && Object.entries(counts).every(([name, count]) =>
  validName(name) && Number.isSafeInteger(count) && count >= 0);

function validChange(change) {
  const itemName = name => name === null || validName(name);
  return validPosition(change) && validName(change.type) && Number.isFinite(change.at) &&
    typeof change.code === "string" && Number.isSafeInteger(change.count) && change.count > 0 &&
    isRecord(change.items) && Object.entries(change.items).every(([name, n]) => validName(name) && Number.isSafeInteger(n)) &&
    isRecord(change.gear) && Object.entries(change.gear).every(([slot, pair]) =>
      ["head", "torso", "legs", "feet", "off-hand"].includes(slot) && itemName(pair?.previous) && itemName(pair?.next));
}

function validTargets(targets) {
  return validName(targets?.profile) && ["pack", "home", "kit", "tools"].every(key =>
    Array.isArray(targets[key]) && targets[key].every(row => typeof row?.label === "string" &&
      Number.isSafeInteger(row.have) && row.have >= 0 && Number.isSafeInteger(row.need) && row.need >= 0 &&
      (row.base === undefined || (Number.isSafeInteger(row.base) && row.base >= 0))));
}

function validRoute(route, maxLength = 64) {
  return validPosition(route?.entrance) && [0, 1, 2, 3].includes(route.direction) &&
    (!route.next || validPosition(route.next)) &&
    [route.route, route.lights].every(list => Array.isArray(list) && list.length <= maxLength && list.every(validPosition));
}

function validCave(route) {
  if (!validRoute(route) || !Number.isInteger(route.targetY) || !isRecord(route.branches)) return false;
  for (const [name, line] of Object.entries(route.branches)) {
    if (!["mine_branch_alpha", "mine_branch_beta"].includes(name) || !validRoute(line)) return false;
  }
  const cells = route.room?.cells;
  if (!route.room) return true;
  return Array.isArray(cells) && cells.length === 9 && cells.every(validPosition) &&
    ["crafting_table", "chest", "furnace", "torch"].every(name => cells.some(c => c.name === name));
}

function validStructure(structure) {
  if (!validPosition(structure) || !validName(structure.id) || !Array.isArray(structure.blocks) ||
      typeof structure.label !== "string" || !structure.blocks.length) return false;
  const gate = structure.gate;
  if (gate && (!validPosition(gate) || !validName(gate.name) || !gate.name.endsWith("_fence_gate"))) return false;
  const bed = structure.bed;
  if (bed && (!validPosition(bed) || !validPosition(bed.head) || !validName(bed.name) ||
      !bed.name.endsWith("_bed") || !Number.isInteger(bed.nights) || bed.nights < 0 ||
      !samePoint(bed, { x: structure.x, y: structure.y, z: structure.z - 1 }) ||
      !samePoint(bed.head, { x: bed.x + 1, y: bed.y, z: bed.z }))) return false;
  return structure.blocks.every(block => validPosition(block) && (block.name === null || validName(block.name)));
}

export function validateMemory(data) {
  if (data?.version !== 1 || !isRecord(data.dimensions) || !isRecord(data.waypoints)) {
    throw new Error("Unrecognized world memory format");
  }
  if (!Number.isSafeInteger(data.deaths) || data.deaths < 0 ||
      (data.inventory && (!validCounts(data.inventory.snapshot?.items) ||
        !Array.isArray(data.inventory.snapshot.tools) || !isRecord(data.inventory.snapshot.equipment))) ||
      (data.location && !validPosition(data.location.snapshot))) {
    throw new Error("Invalid inventory or location");
  }
  for (const area of Object.values(data.dimensions)) {
    if (!isRecord(area) || !isRecord(area.milestones) ||
        !["stations", "chests", "structures", "resources", "history", "blocked"].every(key => Array.isArray(area[key]))) {
      throw new Error("Invalid dimension record");
    }
    if (!area.stations.every(s => validPosition(s) && ["crafting_table", "furnace"].includes(s.name)) ||
        !area.chests.every(s => validPosition(s) && s.name === "chest" && validCounts(s.items) &&
          (!s.space || validCounts(s.space))) ||
        !area.structures.every(validStructure)) throw new Error("Invalid station, chest or structure");
    if (area.targets !== undefined && !validTargets(area.targets)) throw new Error("Invalid supply targets");
    if (area.changes !== undefined && (!Array.isArray(area.changes) || area.changes.length > 80 ||
        !area.changes.every(validChange))) throw new Error("Invalid inventory change history");
    if (!area.blocked.every(validPosition) || !area.resources.every(p => validPosition(p) && validName(p.name)) ||
        (area.grove && (!Array.isArray(area.grove) || !area.grove.every(p =>
          validPosition(p) && validName(p.log) && validName(p.sapling) && p.sapling.endsWith("_sapling")))) ||
        (area.garden && (!Array.isArray(area.garden) || !area.garden.every(p =>
          validPosition(p) && ["wheat", "carrots", "beetroots", "potatoes"].includes(p.crop)))) ||
        (area.sectors && (!isRecord(area.sectors) || !Object.values(area.sectors).every(validPosition))) ||
        (area.lastDeath && (!validPosition(area.lastDeath) ||
          (area.lastDeath.carried !== undefined && !validCounts(area.lastDeath.carried)) ||
          (area.lastDeath.recovered !== undefined && !validCounts(area.lastDeath.recovered)))) ||
        (area.anchor && !validPosition(area.anchor))) {
      throw new Error("Invalid map or garden data");
    }
    if ((area.mine && (!validRoute(area.mine, 144) || !Number.isInteger(area.mine.targetY))) ||
        (area.quarry && !validRoute(area.quarry)) || (area.cave && !validCave(area.cave))) {
      throw new Error("Invalid mine route");
    }
    if ((area.retries && !Array.isArray(area.retries)) ||
        (area.current && !isRecord(area.current)) ||
        (area.stats && (!isRecord(area.stats.actions) || !isRecord(area.stats.reasons))) ||
        (area.stock && (!validName(area.stock.item) || !Number.isInteger(area.stock.count) ||
          area.stock.count < 1 || area.stock.count > 64))) throw new Error("Invalid project data");
  }
  const normalized = sanitizeWaypoints(data.waypoints);
  if (Object.keys(normalized).length !== Object.keys(data.waypoints).length) throw new Error("Invalid waypoint data");
  data.waypoints = normalized;
}

export async function openMemory(config, directory = "data") {
  const file = worldPath(config, directory);
  let data;
  try {
    data = JSON.parse(await fs.readFile(file, "utf8"));
    validateMemory(data);
  } catch (error) {
    if (error.code !== "ENOENT") {
      throw new Error(`Cannot read ${file}. Repair or move it before restarting. ${error.message}`, { cause: error });
    }
    const existing = await fs.readdir(path.dirname(file)).catch(readError => {
      if (readError.code === "ENOENT") return [];
      throw readError;
    });
    const firstWorld = !existing.some(name => name.endsWith(".json"));
    const waypoints = firstWorld ? await loadWaypoints(path.join(directory, "waypoints.json")) : {};
    data = { version: 1, waypoints, dimensions: {}, inventory: null, personality: null, deaths: 0 };
    await atomicWrite(file, JSON.stringify(data, null, 2) + "\n");
  }

  let pending = Promise.resolve();
  let saved = JSON.stringify(data);
  let idleState;
  let idleAt = 0;
  function write() {
    // Capture a consistent snapshot now and serialize renames in call order.
    const snapshot = JSON.stringify(data);
    pending = pending.catch(() => {}).then(async () => {
      if (snapshot === saved) return;
      await atomicWrite(file, JSON.stringify(JSON.parse(snapshot), null, 2) + "\n");
      saved = snapshot;
    });
    return pending;
  }

  function save() {
    idleState = undefined;
    return write();
  }

  // During an uneventful night the clock and wait counter change every
  // second. Defer only those changes, never an item, position or project.
  function checkpoint(now = Date.now()) {
    const here = data.location?.snapshot;
    const dimensions = Object.create(null);
    for (const [name, record] of Object.entries(data.dimensions)) {
      const stats = record.stats && { ...record.stats, waitMs: undefined };
      dimensions[name] = { ...record, stats };
    }
    const signature = JSON.stringify({
      ...data, dimensions, location: here && { ...here, timeOfDay: undefined }
    });
    if (signature === idleState && now >= idleAt && now - idleAt < 15000) return pending;
    idleState = signature;
    idleAt = now;
    return write().catch(error => {
      idleState = undefined;
      throw error;
    });
  }
  function area(dimension) {
    if (!Object.hasOwn(data.dimensions, dimension)) {
      Object.defineProperty(data.dimensions, dimension, {
        value: newDimension(), enumerable: true, writable: true
      });
    }
    return data.dimensions[dimension];
  }
  function observe(bot, action, result) {
    const next = inventorySnapshot(bot);
    const dimension = dimensionOf(bot);
    const pos = bot.entity?.position;
    const previous = data.inventory?.snapshot;
    if (JSON.stringify(previous) !== JSON.stringify(next)) {
      const location = validPosition(action?.position) ? action.position : pos;
      if (validPosition(location)) logChanges(area(dimension), previous, next, point(location), action, result);
      data.inventory = { at: Date.now(), snapshot: next };
    }
    if (pos && [pos.x, pos.y, pos.z].every(Number.isFinite)) {
      const current = {
        dimension, ...point(pos), health: bot.health, food: bot.food,
        day: bot.time?.day, timeOfDay: bot.time?.timeOfDay
      };
      if (JSON.stringify(data.location?.snapshot) !== JSON.stringify(current)) {
        data.location = { at: Date.now(), snapshot: current };
      }
    }
    return area(dimension);
  }
  return { file, data, area, observe, save, checkpoint };
}

export function recordDeath(bot, memory) {
  const dimension = dimensionOf(bot);
  const position = bot.entity?.position;
  memory.data.deaths++;
  if (!position || ![position.x, position.y, position.z].every(Number.isFinite)) return;
  const at = Date.now();
  const location = point(position);
  const carried = carriedItems(memory.data.inventory?.snapshot);
  memory.area(dimension).lastDeath = { ...location, at, attempts: 0, carried, recovered: {} };
  memory.data.waypoints.last_death = {
    ...location, dimension, updatedAt: new Date(at).toISOString()
  };
}

export function rememberStation(area, name, position) {
  const location = point(position);
  if (!["chest", "furnace", "crafting_table"].includes(name)) return;
  const records = name === "chest" ? area.chests : area.stations;
  if (records.some(record => samePoint(record, location) && record.name === name)) return;
  records.unshift({ name, ...location, placedAt: Date.now(), ...(name === "chest" ? { items: {}, checkedAt: null } : {}) });
  records.splice(32);
}
