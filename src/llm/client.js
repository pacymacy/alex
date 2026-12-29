import { buildSystemPrompt } from "./prompt.js";
import { normalizeWaypointName } from "../runtime/waypoints.js";

const ENV_KEYS = {
  openrouter: "OPENROUTER_API_KEY", gemini: "GEMINI_API_KEY", openai: "OPENAI_API_KEY"
};

function usable(key) {
  return typeof key === "string" && key.trim() && !/^(?:REPLACE_ME|REPLACE_WITH_|YOUR_)/i.test(key.trim());
}

export function configuredProviders(config, env = process.env) {
  if (config.enabled === false) return [];
  return config.providers.flatMap(provider => {
    // Don't forward a generic key to every service in a failover chain.
    const generic = config.providers.length === 1 ? env.LLM_API_KEY : undefined;
    const apiKey = [provider.apiKey, env[ENV_KEYS[provider.name]], generic].find(usable);
    return apiKey ? [{ ...provider, apiKey: apiKey.trim() }] : [];
  });
}

export function createPlannerClient(config, { env, request = fetch, now = Date.now } = {}) {
  const providers = configuredProviders(config, env);
  let preferred = 0;
  let calls = [];
  const budget = config.maxRequestsPerHour ?? 60;
  const cooldown = new Map();

  function remaining() {
    calls = calls.filter(at => now() - at < 3600000);
    return Math.max(0, budget - calls.length);
  }

  return {
    available: providers.length > 0 && budget > 0,
    status() {
      return { provider: providers[preferred]?.name ?? "offline", remaining: remaining(), budget };
    },
    async plan({ goal, observation, maxActions, signal }) {
      const errors = [];
      for (let i = 0; i < providers.length && remaining(); i++) {
        signal?.throwIfAborted();
        const index = (preferred + i) % providers.length;
        const provider = providers[index];
        if (cooldown.get(index) > now()) continue;
        calls.push(now());
        try {
          const result = await requestPlan(provider, config, { goal, observation, maxActions, signal }, request);
          signal?.throwIfAborted();
          preferred = index;
          cooldown.delete(index);
          return result;
        } catch (error) {
          signal?.throwIfAborted();
          const reason = error.status ? "HTTP " + error.status
            : error.name === "TimeoutError" ? "timeout" : "request or plan invalid";
          cooldown.set(index, now() + ([401, 403, 429].includes(error.status) ? 60000 : 15000));
          errors.push(provider.name + " " + reason);
        }
      }
      if (errors.length) throw new Error("Planner unavailable: " + errors.join(", "));
      return {
        summary: !providers.length ? "No provider configured." : remaining() ? "Provider cooldown." : "Hourly request budget reached.",
        say: "", actions: [{ type: "wait", ms: 500 }]
      };
    }
  };
}

async function requestPlan(provider, config, input, request) {
  const timeout = AbortSignal.timeout(config.timeoutMs);
  const signal = input.signal ? AbortSignal.any([timeout, input.signal]) : timeout;
  const response = await request(provider.baseUrl + "/chat/completions", {
    method: "POST",
    headers: buildHeaders(provider),
    signal,
    redirect: "error",
    body: JSON.stringify({
      model: provider.model,
      temperature: config.temperature,
      max_tokens: config.maxTokens,
      messages: [
        { role: "system", content: buildSystemPrompt(input.maxActions) },
        { role: "user", content: JSON.stringify({ goal: input.goal, observation: input.observation }) }
      ]
    })
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw Object.assign(new Error("Provider error"), { status: response.status });
  }
  // The fetch signal also covers reading a stalled body.
  const data = await response.json();
  signal.throwIfAborted();
  const content = parseContent(data?.choices?.[0]?.message?.content);
  return sanitizePlan(parsePlan(content), input.maxActions);
}

function buildHeaders(provider) {
  const headers = {
    "content-type": "application/json",
    authorization: `Bearer ${provider.apiKey}`
  };

  if (provider.name === "openrouter") {
    if (provider.siteUrl) {
      headers["HTTP-Referer"] = provider.siteUrl;
    }
    if (provider.appName) {
      headers["X-Title"] = provider.appName;
    }
  }

  return headers;
}

function parseContent(content) {
  if (typeof content === "string") {
    return content;
  }

  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") {
          return part;
        }
        if (part && typeof part.text === "string") {
          return part.text;
        }
        return "";
      })
      .join("\n");
  }

  return "";
}

function parsePlan(content) {
  if (typeof content !== "string" || content.trim().length === 0) {
    return {};
  }

  try {
    return JSON.parse(content);
  } catch {
    const extracted = extractFirstJsonObject(content);
    if (!extracted) {
      return {};
    }
    try {
      return JSON.parse(extracted);
    } catch {
      return {};
    }
  }
}

function sanitizePlan(plan, maxActions) {
  const safePlan = isRecord(plan) ? plan : {};
  const rawActions = Array.isArray(safePlan.actions) ? safePlan.actions : [];
  const actions = rawActions
    .slice(0, maxActions)
    .map(normalizeAction);
  if (!actions.length || actions.some(a => !a)) throw new Error("Invalid plan");

  return {
    summary: asString(safePlan.summary, "").trim().slice(0, 240),
    say: asString(safePlan.say, "").trim().slice(0, 180),
    actions
  };
}

function normalizeAction(action) {
  if (!isRecord(action)) {
    return null;
  }

  const type = asString(action.type, "").trim().toLowerCase();
  switch (type) {
    case "chat": {
      const message = asString(action.message, "").trim().slice(0, 180);
      if (!message || message.startsWith("/")) {
        return null;
      }
      return { type: "chat", message };
    }
    case "move_to": {
      const x = toFiniteNumber(action.x);
      const y = toFiniteNumber(action.y);
      const z = toFiniteNumber(action.z);
      if (x === null || y === null || z === null || Math.max(Math.abs(x), Math.abs(z)) > 30000000 || y < -2048 || y > 2048) {
        return null;
      }
      return {
        type: "move_to",
        x,
        y,
        z,
        radius: toInt(action.radius, 1, 1, 6),
        timeoutMs: toInt(action.timeoutMs, 20000, 1000, 60000)
      };
    }
    case "mine_block": {
      const block = asString(action.block, "").trim().toLowerCase();
      if (!block) {
        return null;
      }
      return {
        type: "mine_block",
        block,
        maxDistance: toInt(action.maxDistance, 24, 2, 64),
        timeoutMs: toInt(action.timeoutMs, 20000, 1000, 60000)
      };
    }
    case "attack_nearest":
      return {
        type: "attack_nearest",
        maxDistance: toInt(action.maxDistance, 10, 2, 30)
      };
    case "follow_player": {
      const username = asString(action.username, "").trim();
      if (!/^[a-zA-Z0-9_]{1,16}$/.test(username)) {
        return null;
      }
      return {
        type: "follow_player",
        username,
        distance: toInt(action.distance, 2, 1, 6),
        durationMs: toInt(action.durationMs, 4000, 500, 30000)
      };
    }
    case "craft_item": {
      const item = asString(action.item, "").trim().toLowerCase();
      if (!item) {
        return null;
      }
      return {
        type: "craft_item",
        item,
        count: toInt(action.count, 1, 1, 64)
      };
    }
    case "place_block": {
      const block = asString(action.block, "").trim().toLowerCase();
      if (!block) {
        return null;
      }
      return {
        type: "place_block",
        block
      };
    }
    case "eat_food":
      return { type: "eat_food" };
    case "flee_hostiles":
      return {
        type: "flee_hostiles",
        maxDistance: toInt(action.maxDistance, 10, 3, 32),
        fleeDistance: toInt(action.fleeDistance, 8, 3, 24),
        durationMs: toInt(action.durationMs, 4000, 500, 30000)
      };
    case "goto_waypoint": {
      const name = normalizeWaypointName(action.name);
      if (!name) {
        return null;
      }
      return {
        type: "goto_waypoint",
        name,
        radius: toInt(action.radius, 2, 1, 8),
        timeoutMs: toInt(action.timeoutMs, 25000, 1000, 60000)
      };
    }
    case "set_waypoint": {
      const name = normalizeWaypointName(action.name);
      if (!name) {
        return null;
      }
      return { type: "set_waypoint", name: ("plan_" + name).slice(0, 24) };
    }
    case "wait":
      return { type: "wait", ms: toInt(action.ms, 1000, 200, 15000) };
    case "stop":
      return { type: "stop" };
    default:
      return null;
  }
}

function extractFirstJsonObject(value) {
  const start = value.indexOf("{");
  if (start < 0) {
    return null;
  }

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = start; i < value.length; i += 1) {
    const char = value[i];

    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (char === "\\") {
        escaped = true;
      } else if (char === "\"") {
        inString = false;
      }
      continue;
    }

    if (char === "\"") {
      inString = true;
      continue;
    }

    if (char === "{") {
      depth += 1;
      continue;
    }

    if (char === "}") {
      depth -= 1;
      if (depth === 0) {
        return value.slice(start, i + 1);
      }
    }
  }

  return null;
}

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value, fallback) {
  return typeof value === "string" ? value : fallback;
}

function toFiniteNumber(value) {
  return Number.isFinite(value) ? value : null;
}

function toInt(value, fallback, min, max) {
  const num = Number(value);
  if (!Number.isFinite(num)) {
    return fallback;
  }
  return clamp(Math.round(num), min, max);
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}
