import fs from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { inventorySnapshot } from "../minecraft/inventory.js";
import { loadWaypoints, sanitizeWaypoints } from "./waypoints.js";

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

export function newDimension() {
  return {
    stations: [], chests: [], structures: [], garden: [], resources: [], blocked: [],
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

function validate(data) {
  if (data?.version !== 1 || !isRecord(data.dimensions) || !isRecord(data.waypoints)) {
    throw new Error("Unrecognized world memory format");
  }
  for (const area of Object.values(data.dimensions)) {
    if (!isRecord(area) || !isRecord(area.milestones) ||
        !["stations", "chests", "structures", "resources", "history", "blocked"].every(key => Array.isArray(area[key]))) {
      throw new Error("Invalid dimension record");
    }
  }
  data.waypoints = sanitizeWaypoints(data.waypoints);
}

export async function openMemory(config, directory = "data") {
  const file = worldPath(config, directory);
  let data;
  try {
    data = JSON.parse(await fs.readFile(file, "utf8"));
    validate(data);
  } catch (error) {
    if (error.code !== "ENOENT") {
      throw new Error(`Cannot read ${file}. Repair or move it before restarting. ${error.message}`);
    }
    const existing = await fs.readdir(path.dirname(file)).catch(error => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
    const firstWorld = !existing.some(name => name.endsWith(".json"));
    const waypoints = firstWorld ? await loadWaypoints(path.join(directory, "waypoints.json")) : {};
    data = { version: 1, waypoints, dimensions: {}, inventory: null, personality: null, deaths: 0 };
    await atomicWrite(file, JSON.stringify(data, null, 2) + "\n");
  }

  let pending = Promise.resolve();
  let saved = JSON.stringify(data);
  function save() {
    // Capture a consistent snapshot now and serialize renames in call order.
    const snapshot = JSON.stringify(data);
    pending = pending.catch(() => {}).then(async () => {
      if (snapshot === saved) return;
      await atomicWrite(file, JSON.stringify(JSON.parse(snapshot), null, 2) + "\n");
      saved = snapshot;
    });
    return pending;
  }
  function area(dimension) {
    if (!Object.hasOwn(data.dimensions, dimension)) {
      Object.defineProperty(data.dimensions, dimension, {
        value: newDimension(), enumerable: true, writable: true
      });
    }
    return data.dimensions[dimension];
  }
  function observe(bot) {
    const next = inventorySnapshot(bot);
    if (JSON.stringify(data.inventory?.snapshot) !== JSON.stringify(next)) {
      data.inventory = { at: Date.now(), snapshot: next };
    }
    const dimension = dimensionOf(bot);
    const pos = bot.entity?.position;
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
  return { file, data, area, observe, save };
}

export function recordDeath(bot, memory) {
  const dimension = dimensionOf(bot);
  const position = bot.entity?.position;
  memory.data.deaths++;
  if (!position || ![position.x, position.y, position.z].every(Number.isFinite)) return;
  const at = Date.now();
  const location = point(position);
  const inventory = memory.data.inventory?.snapshot;
  const carried = { ...inventory?.items };
  for (const [slot, item] of Object.entries(inventory?.equipment ?? {})) {
    if (slot !== "hand" && item) carried[item.name] = (carried[item.name] ?? 0) + item.count;
  }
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
