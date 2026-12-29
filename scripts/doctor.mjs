import { access, constants } from "node:fs/promises";
import mineflayer from "mineflayer";
import { loadConfig, validateConfig } from "../src/config.js";
import { configuredProviders } from "../src/llm/client.js";
import { worldPath } from "../src/runtime/memory.js";
import { readSnapshot } from "../src/journal/server.js";

try {
  const config = await loadConfig(process.argv[2]);
  validateConfig(config);
  const { minecraft, llm } = config;
  const providers = configuredProviders(llm);
  console.log("Node", process.version);
  console.log("Minecraft", minecraft.version || "auto-detect", minecraft.auth, "port", minecraft.port);
  console.log("Owner commands enabled. Replies", config.privateReplies ? "private" : "public");
  console.log("Mode", config.autonomy.goalMode, "autonomy", config.autonomy.enabled, "persona", config.autonomy.personality.active);
  console.log("World memory", config.worldId ? "custom world ID" : "server + port + username");
  console.log("Model providers", providers.map(p => p.name).join(", ") || "none");
  if (minecraft.version && !mineflayer.testedVersions.includes(minecraft.version)) {
    console.warn("This game version is outside Mineflayer's tested list. Try auto-detect.");
  }
  if (minecraft.auth === "offline") console.warn("Use offline mode only on a trusted server. Player names may be impersonated.");
  if (config.autonomy.goalMode === "manual") {
    if (!providers.length || !llm.maxRequestsPerHour) console.warn("Manual model planning unavailable. Use !alex mode auto for local projects.");
  } else if (!config.autonomy.enabled) {
    console.warn("Projects are disabled. Use !alex auto on to start local planning.");
  }
  await access("data", constants.W_OK);
  try {
    const { data, at } = await readSnapshot(worldPath(config));
    const count = Object.keys(data.dimensions).length;
    console.log("Save file OK.", count, count === 1 ? "dimension recorded." : "dimensions recorded.");
    console.log("Last save", new Date(at).toISOString());
    const dimension = data.location?.snapshot?.dimension;
    if (dimension && Object.hasOwn(data.dimensions, dimension)) {
      const area = data.dimensions[dimension];
      console.log("Last dimension", dimension, "known chests", area.chests.length, "structures", area.structures.length);
    }
  } catch (error) {
    if (error.code !== "ENOENT" && !error.message.includes("No saved session")) {
      throw new Error("Cannot read world memory. Repair or move " + worldPath(config) + " before starting.", { cause: error });
    }
    console.log("A new world record will start on join.");
  }
  console.log("Configuration OK. No connection or model request made.");
} catch (error) {
  console.error("[doctor]", error.message);
  process.exitCode = 1;
}
