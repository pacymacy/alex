import test from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../src/config.js";
import { configuredProviders, createPlannerClient } from "../src/llm/client.js";
import { buildObservation } from "../src/minecraft/observe.js";
import { simulation } from "./support/simulation.js";

const { llm } = await loadConfig("config/config.example.json");
const env = { GEMINI_API_KEY: "example-g", OPENAI_API_KEY: "example-o" };
const input = { goal: "gather", observation: {}, maxActions: 2 };
const response = content => Response.json({ choices: [{ message: { content } }] });
const success = () => response('Here is JSON {"summary":"test { }","actions":[{"type":"wait","ms":99999},{"type":"stop"},{"type":"chat","message":"extra"}]}');

test("placeholders yield to provider-specific environment settings", () => {
  assert.deepEqual(configuredProviders(llm, env).map(p => p.name), ["gemini", "openai"]);
  assert.deepEqual(configuredProviders(llm, { LLM_API_KEY: "example" }), []);
  assert.equal(configuredProviders({ providers: [llm.providers[0]] }, { LLM_API_KEY: "example" }).length, 1);
  assert.deepEqual(configuredProviders({ ...llm, enabled: false }, env), []);
});

test("bad plans fail over as a unit and a working provider remains preferred", async () => {
  const calls = [];
  const planner = createPlannerClient(llm, { env, request: async (url, opts) => {
    calls.push(url);
    assert.equal(JSON.parse(opts.body).messages.length, 2);
    return calls.length === 1 ? response('{"actions":[{"type":"move_to","x":null,"y":1,"z":1},{"type":"stop"}]}') : success();
  } });
  const result = await planner.plan(input);
  assert.deepEqual(result.actions, [{ type: "wait", ms: 15000 }, { type: "stop" }]);
  assert.equal(planner.status().provider, "openai");
  await planner.plan(input);
  assert.equal(calls.length, 3);
  assert.equal(calls[1], calls[2]);
});

test("budget counts failures too, cools down and never returns provider response bodies", async () => {
  let clock = 0;
  let calls = 0;
  const planner = createPlannerClient({ ...llm, maxRequestsPerHour: 3 }, {
    now: () => clock, env, request: async () => {
      calls++;
      return new Response("private response", { status: 429 });
    }
  });
  await assert.rejects(planner.plan(input), error => /429/.test(error.message) && !error.message.includes("private"));
  assert.match((await planner.plan(input)).summary, /cooldown/);
  assert.equal(calls, 2);
  clock += 61000;
  await assert.rejects(planner.plan(input));
  assert.equal(planner.status().remaining, 0);
  assert.match((await planner.plan(input)).summary, /budget/);
  assert.equal(calls, 3);
  clock += 3600001;
  assert.equal(planner.status().remaining, 3);
});

test("owner cancellation stops failover and ignores late replies", async () => {
  const controller = new AbortController();
  let calls = 0;
  const planner = createPlannerClient(llm, { env, request: async () => {
    calls++;
    controller.abort();
    return success();
  } });
  await assert.rejects(planner.plan({ ...input, signal: controller.signal }), { name: "AbortError" });
  assert.equal(calls, 1);
});

test("provider timeouts include body decoding", async () => {
  const planner = createPlannerClient({ ...llm, timeoutMs: 10 }, {
    env, request: async () => ({ ok: true, json: () => new Promise(resolve => setTimeout(resolve, 30, {})) })
  });
  await assert.rejects(planner.plan(input), /timeout/);
});

test("observation exposes actual equipment, stack totals and progress without entire blueprints", () => {
  const { bot, state, equipped } = simulation({ coal: 80 });
  bot.players = {};
  state.chatLog = [];
  state.area.structures.push({ label: "Camp", status: "building", confirmed: 5, blocks: [{ x: 1 }] });
  equipped.head = { name: "iron_helmet", count: 1 };
  const obs = buildObservation(bot, state);
  assert.equal(obs.inventory.coal, 80);
  assert.equal(obs.equipment.head.name, "iron_helmet");
  assert.equal(obs.projects.structures[0].confirmed, 5);
  assert.equal(obs.projects.structures[0].blocks, undefined);
});
