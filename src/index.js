import mineflayer from "mineflayer";
import pathfinder from "mineflayer-pathfinder";
import { loadConfig, validateConfig } from "./config.js";
import { createPlannerClient } from "./llm/client.js";
import { openMemory } from "./runtime/memory.js";
import { startSession } from "./runtime/session.js";
import { maintainConnection } from "./runtime/connection.js";

async function start() {
  const config = await loadConfig(process.argv[2]);
  validateConfig(config);
  const memory = await openMemory(config);
  const planner = createPlannerClient(config.llm);
  console.log("[alex] World memory", memory.file, "planner", planner.status().provider);
  const stop = new AbortController();
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => stop.abort());
  await maintainConnection(controls => {
    const bot = mineflayer.createBot({
      ...config.minecraft, version: config.minecraft.version || undefined
    });
    bot.loadPlugin(pathfinder.pathfinder);
    return startSession(bot, config, planner, memory, controls);
  }, { attempts: config.autonomy.reconnectAttempts, signal: stop.signal });
}

start().catch(error => {
  console.error("[alex]", error.message);
  process.exitCode = 1;
});
