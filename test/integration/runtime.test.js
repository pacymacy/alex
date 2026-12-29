import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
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
  const points = JSON.parse(await readFile(world.cwd + "/data/waypoints.json", "utf8"));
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
