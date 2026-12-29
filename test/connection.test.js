import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { maintainConnection } from "../src/runtime/connection.js";

function fixture(events, attempts = 3) {
  const sleeps = [];
  let time = 0;
  const closed = [];
  const sessions = [];
  const signal = new AbortController().signal;
  const run = maintainConnection(controls => {
    const n = sessions.length;
    assert.equal(n, closed.length);
    sessions.push(controls);
    const bot = new EventEmitter();
    const { spawned, reason = "socketClosed", error, kick } = events[n];
    queueMicrotask(() => {
      if (spawned != null) {
        bot.emit("spawn");
        time += spawned;
      }
      if (error) return bot.emit("error", Object.assign(new Error(), { code: error }));
      if (kick) bot.emit("kicked", "stopping");
      bot.emit("end", reason);
    });
    return {
      bot,
      state: { paused: true, goal: "Gather wood", goalMode: "auto", autonomyEnabled: true, safetyEnabled: true,
        busy: true, chatLog: ["message"] },
      async close() { closed.push(n); }
    };
  }, { attempts, signal, log() {}, now: () => time, wait: async ms => { sleeps.push(ms); } });
  return { run, sleeps, sessions, closed };
}

test("limited exponential backoff carries controls but no pending work or chat across sessions", async () => {
  const f = fixture([{ spawned: 100 }, { error: "ECONNREFUSED" }, { spawned: 100 }, { spawned: 100 }]);
  await assert.rejects(f.run, /Disconnected/);
  assert.deepEqual(f.sleeps, [3000, 6000, 12000]);
  assert.deepEqual(f.closed, [0, 1, 2, 3]);
  assert.deepEqual(f.sessions[2], {
    paused: true, goal: "Gather wood", goalMode: "auto", autonomyEnabled: true, safetyEnabled: true
  });
});

test("a stable connection restores the retry allowance", async () => {
  const f = fixture([{ spawned: 20, reason: "keepAliveError" }, { spawned: 301000 }, { kick: true }], 1);
  await f.run;
  assert.deepEqual(f.sleeps, [3000, 3000]);
});

test("startup errors, disabled retries and explicit protocol errors stop without retry", async () => {
  for (const [event, attempts] of [[{ error: "ECONNREFUSED" }, 3], [{ spawned: 10 }, 0],
    [{ spawned: 10, reason: "differentVersionError" }, 3], [{ error: "login-error" }, 3]]) {
    const f = fixture([event], attempts);
    await assert.rejects(f.run, /Disconnected/);
    assert.deepEqual(f.sleeps, []);
    assert.deepEqual(f.closed, [0]);
  }
  const f = fixture([{ spawned: 10 }, { error: "login-error" }]);
  await assert.rejects(f.run, /loginError/);
  assert.deepEqual(f.sleeps, [3000]);
});
