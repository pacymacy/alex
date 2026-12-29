// Optional independent drop and pickup test. Flying Squid is installed
// separately so neither the bot nor its normal tests depend on another server.
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { Vec3 } from "vec3";
import { openMemory } from "../src/runtime/memory.js";

const prefix = resolve(process.argv[2] ?? ".local-test");
const requireServer = createRequire(join(prefix, "package.json"));
const entry = fileURLToPath(new URL("../src/index.js", import.meta.url));

async function trial() {
  let squid;
  try {
    squid = requireServer("flying-squid");
  } catch (error) {
    if (error.code !== "MODULE_NOT_FOUND") throw error;
    throw new Error("Install Flying Squid first. See docs/validation.md.", { cause: error });
  }
  const settings = requireServer("flying-squid/config/default-settings.json");
  const cwd = await mkdtemp(join(tmpdir(), "alex-independent-"));
  const version = "1.20.4";
  let server;
  let child;
  try {
    server = squid.createMCServer({
      ...settings, version, host: "127.0.0.1", port: 0, "online-mode": false,
      gameMode: 0, "view-distance": 3, worldFolder: join(cwd, "level"), logging: false,
      generation: { name: "superflat", options: { seed: 15, middleThickness: 62 } }
    });
    await server.waitForReady(10000);
    if (server._server.socketServer.address().address !== "127.0.0.1") throw new Error("Expected loopback");
    server.getSpawnPoint = async () => new Vec3(8.5, 64, 8.5);
    for (const x of [13, 17, 21, 24]) {
      for (let i = 0; i < 4; i++) {
        await server.overworld.setBlockStateId(new Vec3(x, 64 + i, 8), server.registry.blocksByName.oak_log.defaultState);
      }
    }

    const config = {
      ownerUsername: "Owner", loopIntervalMs: 1000, llm: { enabled: false },
      minecraft: { host: "127.0.0.1", port: server.listeningPort, username: "AlexTest", auth: "offline", version }
    };
    await writeFile(join(cwd, "test.json"), JSON.stringify(config));
    const memory = await openMemory(config, join(cwd, "data"));
    memory.area("overworld").stock = { item: "oak_log", count: 4, startedAt: Date.now() };
    await memory.save();
    child = spawn(process.execPath, [entry, "test.json"], {
      cwd, env: { PATH: process.env.PATH }, stdio: ["ignore", "inherit", "inherit"]
    });
    const deadline = Date.now() + 70000;
    while (Date.now() < deadline && child.exitCode === null && !child.signalCode) {
      await delay(200);
      const player = server.players[0];
      if (!player?.inventory) continue;
      const current = JSON.parse(await readFile(memory.file, "utf8"));
      const area = current.dimensions.overworld;
      if (!area.stock.completedAt) continue;
      const logs = player.inventory.items().filter(i => i.name === "oak_log").reduce((n, i) => n + i.count, 0);
      if (player.gameMode !== 0 || logs < 4 || current.inventory.snapshot.items.oak_log !== logs ||
          (area.stats?.actions.mine_block ?? 0) < 4 || area.stats?.reasons.UNKNOWN_ERROR) {
        throw new Error("Expected matching inventory and verified survival-mode log collection.");
      }
      console.log("Server and journal agree on", logs, "oak logs.", JSON.stringify(area.stats));
      return;
    }
    throw new Error("Independent collection test did not finish in time.");
  } finally {
    if (child && child.exitCode === null && !child.signalCode) {
      const exited = once(child, "exit");
      child.kill("SIGTERM");
      await Promise.race([exited, delay(2500)]);
      if (child.exitCode === null && !child.signalCode) {
        child.kill("SIGKILL");
        await exited;
      }
    }
    await server?.destroy();
    await rm(cwd, { force: true, recursive: true });
  }
}

// The optional server keeps a console reader alive after destroy().
try {
  await trial();
  process.exit(0);
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
