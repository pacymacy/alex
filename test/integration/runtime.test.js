import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { startWorld } from "../support/server.js";

test("Alex joins, accepts owner commands, saves a waypoint and exits", async t => {
  const world = await startWorld(t);
  world.command("pause", "Visitor");
  world.command("status");
  await world.until(() => world.messages.some(m => m.includes("paused=false")));
  world.command("pause");
  await world.until(() => world.messages.some(m => m.includes("[alex] paused")));
  world.command("wp set hill");
  await world.until(() => world.messages.some(m => m.includes("waypoint set: hill")));
  const dir = world.cwd + "/data/worlds/";
  const [file] = await readdir(dir);
  const { waypoints: points } = JSON.parse(await readFile(dir + file, "utf8"));
  assert.equal(points.hill.y, 64);
  world.child.kill("SIGINT");
  await world.until(() => world.child.exitCode !== null);
  assert.equal(world.child.exitCode, 0);
});

test("modern hostile mobs are visible to the safety system", async t => {
  const world = await startWorld(t);
  world.command("pause");
  world.mob("cow", { x: 8, y: 64, z: 9 }, 98);
  world.mob("zombie", { x: 8, y: 64, z: 10 });
  world.command("status");
  await world.until(() => world.messages.some(m => m.includes("hostiles=")));
  assert.match(world.messages.find(m => m.includes("hostiles=")), /hostiles=1/);
});

test("owner pause cancels travel in progress and does not report arrival", async t => {
  const world = await startWorld(t);
  world.command("pause");
  world.command("wp set camp");
  await world.until(() => world.messages.some(m => m.includes("waypoint set")));
  world.teleport({ x: -9.5, y: 64, z: 8.5 });
  await world.until(() => world.position.x < -9);
  world.command("wp goto camp");
  await world.until(() => world.position.x > -8);
  world.command("pause");
  await world.until(() => world.messages.filter(m => m.includes("[alex] paused")).length === 2);
  await world.until(() => world.output.includes("CANCELLED"));
  world.command("status");
  await world.until(() => world.messages.some(m => m.includes("paused=true")));
  assert.ok(world.position.x < 0);
  assert.equal(world.messages.some(m => m.includes("moved to waypoint")), false);
});

test("torch placement verifies non-solid blocks and avoids the bot's feet", async t => {
  const world = await startWorld(t);
  world.command("pause");
  world.command("wp set home");
  await world.until(() => world.messages.some(m => m.includes("waypoint set")));
  world.slot(36, "torch", 2);
  world.client.write("update_time", { age: 15000n, time: 15000n });
  let placed;
  world.client.on("block_place", packet => {
    placed = { ...packet.location, y: packet.location.y + 1 };
    world.block(placed, "torch");
    world.slot(36, "torch", 1);
  });
  world.command("tick");
  await world.until(() => world.output.includes("place_block=OK"));
  assert.equal(placed.y, 64);
  assert.ok(placed.x !== 8 || placed.z !== 8);
});
