import { access, constants } from "node:fs/promises";
import mineflayer from "mineflayer";
import { loadConfig, validateConfig } from "../src/config.js";
import { configuredProviders } from "../src/llm/client.js";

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
  if (config.autonomy.goalMode === "manual" || !config.autonomy.enabled) {
    if (!providers.length || !llm.maxRequestsPerHour) console.warn("Manual model planning unavailable. Use !alex auto on and !alex mode auto for local projects.");
  }
  await access("data", constants.W_OK);
  console.log("Configuration OK. No connection or model request made.");
} catch (error) {
  console.error("[doctor]", error.message);
  process.exitCode = 1;
}
