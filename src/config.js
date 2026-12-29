import fs from "node:fs/promises";
import path from "node:path";

const DEFAULT_CONFIG_PATH = "config/config.local.json";
const DEFAULT_PROVIDER_ORDER = ["openrouter", "gemini", "openai"];
const PERSONALITY_DEFAULT = "default";
const PERSONALITY_CAVE_DWELLER = "cave_dweller";
const SUPPORTED_PERSONALITIES = new Set([
  PERSONALITY_DEFAULT,
  PERSONALITY_CAVE_DWELLER
]);
const DEFAULT_PERSONALITY_POLICIES = {
  [PERSONALITY_CAVE_DWELLER]: {
    surfaceRiskTolerance: 0.2,
    maxSurfaceMinutesPerTrip: 6,
    undergroundBaseDepthTarget: 56,
    hostileAvoidanceWeight: 0.9,
    explorationWeight: 0.25,
    buildingWeight: 0.6,
    minTorchReserve: 32,
    minFoodReserve: 8,
    minCoalReserve: 12,
    minIronReserve: 12,
    preferredMission: "underground_progression"
  }
};
const PROVIDER_DEFAULTS = {
  openrouter: {
    baseUrl: "https://openrouter.ai/api/v1",
    model: "openai/gpt-4o-mini"
  },
  gemini: {
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    model: "gemini-2.5-flash"
  },
  openai: {
    baseUrl: "https://api.openai.com/v1",
    model: "gpt-4.1-mini"
  }
};

export async function loadConfig(customPath) {
  const cwd = process.cwd();
  const requestedPath = customPath
    ? path.resolve(cwd, customPath)
    : path.resolve(cwd, DEFAULT_CONFIG_PATH);

  const configPath = requestedPath;
  let rawConfig;
  try {
    rawConfig = await fs.readFile(configPath, "utf8");
  } catch (error) {
    if (!customPath && error.code === "ENOENT") {
      throw new Error("Missing local config. Run npm run setup, then edit config/config.local.json.", { cause: error });
    }
    throw new Error(`Could not read config at ${configPath}: ${error.code}`, { cause: error });
  }
  let parsed;
  try {
    parsed = JSON.parse(rawConfig);
  } catch {
    // JSON parser diagnostics can include excerpts from sensitive config fields.
    throw new Error(`Config is not valid JSON (${configPath}).`);
  }

  if (!isRecord(parsed)) {
    throw new Error(`Config root must be an object (${configPath}).`);
  }

  const mc = isRecord(parsed.minecraft) ? parsed.minecraft : {};
  if (mc.port !== undefined && (!Number.isInteger(Number(mc.port)) || Number(mc.port) < 1 || Number(mc.port) > 65535)) {
    throw new Error("minecraft.port must be an integer from 1 to 65535.");
  }
  const autonomy = isRecord(parsed.autonomy) ? parsed.autonomy : {};
  const personalities = isRecord(parsed.personalities) ? parsed.personalities : {};
  const llm = isRecord(parsed.llm) ? parsed.llm : {};

  return {
    worldId: asString(parsed.worldId, "").trim().slice(0, 80),
    minecraft: {
      host: asNonEmptyString(mc.host, "127.0.0.1"),
      port: asInteger(mc.port, 25565, 1, 65535),
      username: asNonEmptyString(mc.username, "alex_bot"),
      auth: asNonEmptyString(mc.auth, "offline"),
      version: asString(mc.version, "").trim()
    },
    privateReplies: asBoolean(parsed.privateReplies, true),
    ownerUsername: asNonEmptyString(parsed.ownerUsername, ""),
    initialGoal: asNonEmptyString(parsed.initialGoal, "Collect wood and stay safe."),
    autonomy: {
      enabled: asBoolean(autonomy.enabled, true),
      sleepWhenAlone: asBoolean(autonomy.sleepWhenAlone, true),
      deepMining: asBoolean(autonomy.deepMining, true),
      reconnectAttempts: asInteger(autonomy.reconnectAttempts, 3, 0, 5),
      goalMode: normalizeGoalMode(autonomy.goalMode),
      personality: normalizePersonalityConfig(
        isRecord(autonomy.personality) ? autonomy.personality : {},
        personalities
      )
    },
    loopIntervalMs: asInteger(parsed.loopIntervalMs, 1250, 1000, 60000),
    maxActionsPerTick: asInteger(parsed.maxActionsPerTick, 3, 1, 8),
    chatCooldownMs: asInteger(parsed.chatCooldownMs, 4000, 500, 60000),
    llm: {
      ...normalizeLlmConfig(llm),
      enabled: asBoolean(llm.enabled, true),
      maxRequestsPerHour: asInteger(llm.maxRequestsPerHour, 60, 0, 3600),
      minIntervalMs: asInteger(llm.minIntervalMs, 10000, 1000, 600000),
      includeChat: asBoolean(llm.includeChat, false)
    }
  };
}

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value, fallback) {
  return typeof value === "string" ? value : fallback;
}

function asNonEmptyString(value, fallback) {
  const str = asString(value, "").trim();
  return str.length > 0 ? str : fallback;
}

function asInteger(value, fallback, min, max) {
  const num = Number(value);
  if (!Number.isFinite(num)) {
    return fallback;
  }

  return clamp(Math.round(num), min, max);
}

function asNumber(value, fallback, min, max) {
  const num = Number(value);
  if (!Number.isFinite(num)) {
    return fallback;
  }

  return clamp(num, min, max);
}

function asBoolean(value, fallback) {
  if (typeof value === "boolean") {
    return value;
  }
  return fallback;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function stripTrailingSlash(value) {
  return value.replace(/\/+$/, "");
}

function normalizeGoalMode(value) {
  const mode = asString(value, "").trim().toLowerCase();
  return mode === "manual" ? "manual" : "auto";
}

function normalizePersonalityConfig(autonomyPersonality, rawPersonalities) {
  const active = normalizePersonalityName(
    asString(autonomyPersonality.active, PERSONALITY_DEFAULT)
  );
  const allowHotSwap = asBoolean(autonomyPersonality.allowHotSwap, true);

  return {
    active,
    allowHotSwap,
    policies: {
      [PERSONALITY_CAVE_DWELLER]: normalizeCaveDwellerPolicy(
        rawPersonalities[PERSONALITY_CAVE_DWELLER]
      )
    }
  };
}

function normalizePersonalityName(value) {
  const name = asString(value, "").trim().toLowerCase();
  return SUPPORTED_PERSONALITIES.has(name) ? name : PERSONALITY_DEFAULT;
}

function normalizeCaveDwellerPolicy(value) {
  const raw = isRecord(value) ? value : {};
  const defaults = DEFAULT_PERSONALITY_POLICIES[PERSONALITY_CAVE_DWELLER];

  return {
    surfaceRiskTolerance: asNumber(
      raw.surfaceRiskTolerance,
      defaults.surfaceRiskTolerance,
      0,
      1
    ),
    maxSurfaceMinutesPerTrip: asInteger(
      raw.maxSurfaceMinutesPerTrip,
      defaults.maxSurfaceMinutesPerTrip,
      1,
      60
    ),
    undergroundBaseDepthTarget: asInteger(
      raw.undergroundBaseDepthTarget,
      defaults.undergroundBaseDepthTarget,
      16,
      62
    ),
    hostileAvoidanceWeight: asNumber(
      raw.hostileAvoidanceWeight,
      defaults.hostileAvoidanceWeight,
      0,
      1
    ),
    explorationWeight: asNumber(
      raw.explorationWeight,
      defaults.explorationWeight,
      0,
      1
    ),
    buildingWeight: asNumber(raw.buildingWeight, defaults.buildingWeight, 0, 1),
    minTorchReserve: asInteger(raw.minTorchReserve, defaults.minTorchReserve, 0, 512),
    minFoodReserve: asInteger(raw.minFoodReserve, defaults.minFoodReserve, 0, 256),
    minCoalReserve: asInteger(raw.minCoalReserve, defaults.minCoalReserve, 0, 512),
    minIronReserve: asInteger(raw.minIronReserve, defaults.minIronReserve, 0, 512),
    preferredMission: asNonEmptyString(
      raw.preferredMission,
      defaults.preferredMission
    )
  };
}

function normalizeLlmConfig(llm) {
  const temperature = asNumber(llm.temperature, 0.2, 0, 2);
  const maxTokens = asInteger(llm.maxTokens, 320, 64, 4096);
  const timeoutMs = asInteger(llm.timeoutMs, 20000, 1000, 120000);

  if (isLegacySingleProviderConfig(llm)) {
    return {
      providerOrder: ["primary"],
      providers: [
        {
          name: "primary",
          baseUrl: stripTrailingSlash(
            asNonEmptyString(llm.baseUrl, "https://api.openai.com/v1")
          ),
          model: asNonEmptyString(llm.model, "gpt-4.1-mini"),
          apiKey: asString(llm.apiKey, "").trim(),
          siteUrl: asString(llm.siteUrl, "").trim(),
          appName: asString(llm.appName, "").trim()
        }
      ],
      temperature,
      maxTokens,
      timeoutMs
    };
  }

  const providerOrder = normalizeProviderOrder(llm.providerOrder);
  const providers = providerOrder.map((name) =>
    normalizeProvider(name, llm[name], PROVIDER_DEFAULTS[name])
  );

  return {
    providerOrder,
    providers,
    temperature,
    maxTokens,
    timeoutMs
  };
}

function normalizeProviderOrder(value) {
  const seen = new Set();
  const normalized = [];

  if (Array.isArray(value)) {
    for (const entry of value) {
      const name = asString(entry, "").trim().toLowerCase();
      if (!name || !Object.hasOwn(PROVIDER_DEFAULTS, name) || seen.has(name)) {
        continue;
      }
      seen.add(name);
      normalized.push(name);
    }
  }

  if (normalized.length > 0) {
    return normalized;
  }

  return [...DEFAULT_PROVIDER_ORDER];
}

function normalizeProvider(name, value, defaults) {
  const raw = isRecord(value) ? value : {};

  return {
    name,
    baseUrl: stripTrailingSlash(asNonEmptyString(raw.baseUrl, defaults.baseUrl)),
    model: asNonEmptyString(raw.model, defaults.model),
    apiKey: asString(raw.apiKey, "").trim(),
    siteUrl: asString(raw.siteUrl, "").trim(),
    appName: asString(raw.appName, "").trim()
  };
}

function isLegacySingleProviderConfig(llm) {
  return (
    typeof llm.baseUrl === "string" ||
    typeof llm.model === "string" ||
    typeof llm.apiKey === "string"
  );
}

export function validateConfig(config) {
  if (!/^[a-zA-Z0-9_]{1,16}$/.test(config.ownerUsername)) {
    throw new Error("Set ownerUsername to your Minecraft Java name (1–16 characters).");
  }
  if (config.minecraft.username.toLowerCase() === config.ownerUsername.toLowerCase()) {
    throw new Error("Use different names for Alex and the owner.");
  }
  if (!["offline", "microsoft"].includes(config.minecraft.auth)) {
    throw new Error("minecraft.auth must be offline or microsoft.");
  }
  if (config.minecraft.auth === "offline" && !/^[a-zA-Z0-9_]{1,16}$/.test(config.minecraft.username)) {
    throw new Error("Invalid offline bot username.");
  }
  if (/\s|\//.test(config.minecraft.host)) throw new Error("Use a hostname or IP without a URL scheme.");
  if (config.llm.enabled) {
    for (const provider of config.llm.providers) {
      if (!URL.canParse(provider.baseUrl) || !["http:", "https:"].includes(new URL(provider.baseUrl).protocol)) {
        throw new Error("Invalid baseUrl for " + provider.name);
      }
    }
  }
}
