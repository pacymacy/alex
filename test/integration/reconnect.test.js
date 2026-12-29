import test from "node:test";
import assert from "node:assert/strict";
import { startWorld } from "../support/server.js";

test("a dropped socket preserves a paused owner session, then Alex can resume and work", async t => {
  const world = await startWorld(t);
  world.command("pause");
  world.command("wp set refuge");
  await world.until(() => world.messages.some(m => m.includes("waypoint set: refuge")));
  await world.disconnectAndRejoin();
  assert.match(world.output, /Rejoining in 3s/);
  const second = world.messages.length;
  world.command("status");
  world.command("wp info refuge");
  await world.until(() => world.messages.length >= second + 2);
  assert.ok(world.messages.slice(second).some(m => m.includes("paused=true")));
  assert.ok(world.messages.slice(second).some(m => m.includes("refuge") && m.includes("64")));
  world.command("resume");
  await world.until(() => world.output.includes("set_waypoint=OK"));
  assert.equal(world.messages.filter(m => m.includes("online")).length, 2);
  world.child.kill("SIGTERM");
  await world.until(() => world.child.exitCode !== null);
  assert.equal(world.child.exitCode, 0);
});

test("an explicit server kick ends the process without reconnecting", async t => {
  const world = await startWorld(t);
  world.client.end("Shutting down");
  await world.until(() => world.child.exitCode !== null);
  assert.match(world.output, /Kicked/);
  assert.doesNotMatch(world.output, /Rejoining/);
});

test("shutdown during a retry delay cancels the next connection", async t => {
  const world = await startWorld(t);
  world.client.socket.destroy();
  await world.until(() => world.output.includes("Rejoining"));
  world.child.kill("SIGINT");
  await world.until(() => world.child.exitCode !== null, 2500);
  assert.equal(world.child.exitCode, 0);
  assert.equal(world.messages.filter(m => m.includes("online")).length, 1);
});
