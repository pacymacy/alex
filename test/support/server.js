// Small loopback-only protocol fixture. No account, external server or model required.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import protocol from "minecraft-protocol";
import minecraftData from "minecraft-data";
import chunkLoader from "prismarine-chunk";
import itemLoader from "prismarine-item";
import nbt from "prismarine-nbt";
import { Vec3 } from "vec3";

const spawnPoint = new Vec3(8.5, 64, 8.5);

function terrainAt(y, soilDepth, bottom) {
  if (y === 63) return "grass_block";
  if (y >= 64 || !soilDepth || y < bottom) return "air";
  if (y < 0) return "deepslate";
  return y >= 64 - soilDepth ? "dirt" : "stone";
}

function flatChunk(version, data, soilDepth, bottom) {
  const Chunk = chunkLoader(version);
  const chunk = new Chunk();
  for (let x = 0; x < 16; x++) {
    for (let z = 0; z < 16; z++) {
      for (let y = soilDepth ? bottom : 63; y < 64; y++) {
        chunk.setBlockStateId(new Vec3(x, y, z), data.blocksByName[terrainAt(y, soilDepth, bottom)].defaultState);
      }
    }
  }
  return chunk.dump();
}

export async function startWorld(t, overrides = {}, {
  radius = 1, prepare, version = "1.20.4", daylight = false, soilDepth = 0, bottom = 36
} = {}) {
  const data = minecraftData(version);
  const Item = itemLoader(version);
  const cwd = await mkdtemp(join(tmpdir(), "alex-test-"));
  const server = protocol.createServer({
    host: "127.0.0.1", port: 0, "online-mode": false, version
  });
  let child;
  let output = "";
  t.after(async () => {
    if (child && child.exitCode === null && !child.signalCode) {
      const exited = once(child, "exit");
      child.kill("SIGKILL");
      await exited;
    }
    server.close();
    await rm(cwd, { force: true, recursive: true });
  });
  await once(server, "listening");
  const config = {
    ownerUsername: "Owner",
    loopIntervalMs: 1000,
    ...overrides,
    minecraft: {
      host: "127.0.0.1", port: server.socketServer.address().port,
      version, auth: "offline", username: "AlexTest"
    }
  };
  await writeFile(join(cwd, "test.json"), JSON.stringify(config));
  if (prepare) await prepare(config, cwd);
  const joined = once(server, "playerJoin", { signal: AbortSignal.timeout(10000) });
  child = spawn(process.execPath, [resolve("src/index.js"), "test.json"], {
    cwd, env: { ...process.env, OPENAI_API_KEY: "", OPENROUTER_API_KEY: "", GEMINI_API_KEY: "", LLM_API_KEY: "" }
  });
  const capture = chunk => { output = (output + chunk).slice(-6000); };
  child.stdout.on("data", capture);
  child.stderr.on("data", capture);
  let [client] = await joined.catch(() => { throw new Error("Join failed\n" + output); });
  const messages = [];
  let pos = spawnPoint.clone();
  const track = packet => { pos = new Vec3(packet.x, packet.y, packet.z); };
  const world = {
    child, cwd, messages, version,
    get client() { return client; },
    async disconnectAndRejoin() {
      const reconnect = once(server, "playerJoin", { signal: AbortSignal.timeout(12000) });
      client.socket.destroy();
      [client] = await reconnect;
      pos = spawnPoint.clone();
      await spawnClient();
    },
    terrain: location => terrainAt(location.y, soilDepth, bottom),
    get position() { return pos; },
    get output() { return output; },
    async until(condition, timeout = 6000, interval = 25) {
      const end = Date.now() + timeout;
      while (!await condition()) {
        if (Date.now() >= end || child.exitCode !== null || child.signalCode) {
          throw new Error(`Expected ${condition}. Last messages ${messages.slice(-5)}\n${output}`);
        }
        await delay(interval);
      }
    },
    command(text, username = "Owner") {
      client.write("system_chat", { content: nbt.comp({ text: nbt.string(`<${username}> !alex ${text}`) }), isActionBar: false });
    },
    teleport(position = spawnPoint) {
      client.write("position", { ...position, dx: 0, dy: 0, dz: 0, yaw: 0, pitch: 0, flags: {}, teleportId: 1 });
    },
    health(health = 20, food = 20) {
      client.write("update_health", { health, food, foodSaturation: 0 });
    },
    async respawn(position = spawnPoint) {
      const command = once(client, "client_command", { signal: AbortSignal.timeout(6000) });
      world.health(0);
      await command;
      client.write("respawn", {
        worldState: data.loginPacket.worldState,
        dimension: "minecraft:overworld", worldName: "minecraft:overworld",
        hashedSeed: 0n, gamemode: 0, previousGamemode: 0, isFlat: true,
        isDebug: false, portalCooldown: 0, copyMetadata: true
      });
      world.teleport(position);
      world.health();
    },
    slot(slot, name, count = 1, damage = 0) {
      const item = name ? new Item(data.itemsByName[name].id, count) : null;
      if (item && damage) item.durabilityUsed = damage;
      client.write("set_slot", { windowId: 0, stateId: 1, slot, item: Item.toNotch(item) });
    },
    block(location, name, age) {
      const state = data.blocksByName[name];
      client.write("block_change", { location, type: age === undefined ? state.defaultState : state.minStateId + age });
    },
    item(name, location, entityId = 98) {
      world.mob("item", location, entityId);
      const item = new Item(data.itemsByName[name].id, 1);
      client.write("entity_metadata", {
        entityId, metadata: [{ key: 8, type: "item_stack", value: Item.toNotch(item) }]
      });
    },
    mob(name, location, entityId = 99) {
      client.write("spawn_entity", {
        entityId, objectUUID: randomUUID(), type: data.entitiesByName[name].id,
        ...location, pitch: 0, yaw: 0, headPitch: 0, objectData: 0,
        velocityX: 0, velocityY: 0, velocityZ: 0
      });
    }
  };
  const chunkData = flatChunk(version, data, soilDepth, bottom);
  async function spawnClient() {
    const first = messages.length;
    client.on("position", track);
    client.on("position_look", track);
    client.on("chat_message", ({ message }) => messages.push(message));
    client.on("chat_command", ({ command }) => messages.push("/" + command));
    client.write("login", { ...data.loginPacket, entityId: client.id, gameMode: 0, isFlat: true });
    const heightmaps = data.version[">="]("1.21.5") ? [] : nbt.comp({});
    for (let x = -radius; x <= radius; x++) {
      for (let z = -radius; z <= radius; z++) {
        client.write("map_chunk", {
          x, z, heightmaps, chunkData, blockEntities: [],
          // Y 64..79 is section 8 above -64, plus the border section.
          skyLightMask: daylight ? [[0, 512]] : [], blockLightMask: [], emptySkyLightMask: [], emptyBlockLightMask: [],
          skyLight: daylight ? [Buffer.alloc(2048, 255)] : [], blockLight: []
        });
      }
    }
    world.teleport();
    client.write("held_item_slot", { slot: 0 });
    world.health();
    await world.until(() => messages.slice(first).some(s => s.includes("online")));
  }
  await spawnClient();
  return world;
}
