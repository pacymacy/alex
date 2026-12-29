import { setTimeout as delay } from "node:timers/promises";

const NETWORK_ERRORS = new Set(["ECONNRESET", "ECONNREFUSED", "ETIMEDOUT", "ENETUNREACH", "EHOSTUNREACH", "EAI_AGAIN"]);
const STABLE_AFTER = 300000;

// Keep one session alive at a time. Only rejoin a world in which the bot has
// already spawned. A kick, authentication error or operator stop is final.
export async function maintainConnection(connect, { attempts, signal, wait = delay, now = Date.now, log = console.log }) {
  let controls;
  let retries = 0;
  while (!signal.aborted) {
    const session = connect(controls);
    const { bot, state } = session;
    let spawnedAt;
    let kicked = false;
    let failed = false;
    bot.once("spawn", () => { spawnedAt = now(); });
    bot.once("kicked", () => { kicked = true; });
    const closed = Promise.withResolvers();
    const onAbort = () => closed.resolve("shutdown");
    const onError = error => {
      // Version discovery and authentication can fail before the socket
      // exists. In those cases the protocol library might never emit end.
      if (spawnedAt !== undefined || kicked) return;
      failed = true;
      closed.resolve(NETWORK_ERRORS.has(error.code) ? "socketClosed" : "loginError");
    };
    bot.once("end", closed.resolve);
    bot.on("error", onError);
    signal.addEventListener("abort", onAbort, { once: true });
    const reason = await closed.promise;
    bot.off("end", closed.resolve);
    bot.off("error", onError);
    signal.removeEventListener("abort", onAbort);
    try {
      await session.close();
    } finally {
      if (failed || signal.aborted) bot.quit?.("shutdown");
    }
    if (signal.aborted || kicked) return;
    if (spawnedAt !== undefined) {
      if (now() - spawnedAt >= STABLE_AFTER) retries = 0;
      const { paused, goal, goalMode, autonomyEnabled, safetyEnabled } = state;
      controls = { paused, goal, goalMode, autonomyEnabled, safetyEnabled };
    }
    if (!controls || !["socketClosed", "keepAliveError"].includes(reason) || retries >= attempts) {
      throw new Error("Disconnected (" + reason + "). Check the server and connection before restarting.");
    }
    const seconds = Math.min(60, 3 * 2 ** retries);
    log("[alex] Connection lost. Rejoining in " + seconds + "s (" + (++retries) + "/" + attempts + ").");
    try {
      await wait(seconds * 1000, undefined, { signal });
    } catch (error) {
      if (!signal.aborted) throw error;
    }
  }
}
