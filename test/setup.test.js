import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, writeFile, rm, readFile, copyFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { loadConfig, validateConfig } from "../src/config.js";
import { openMemory } from "../src/runtime/memory.js";

async function setup(t) {
  const cwd = await mkdtemp(join(tmpdir(), "alex-config-"));
  t.after(() => rm(cwd, { force: true, recursive: true }));
  await mkdir(join(cwd, "data"));
  await mkdir(join(cwd, "config"));
  await copyFile("config/config.example.json", join(cwd, "config/config.example.json"));
  return { cwd, local: join(cwd, "config/config.local.json") };
}

test("setup never overwrites user edits and doctor does not print keys", async t => {
  const { cwd, local } = await setup(t);
  const run = script => execFileSync(process.execPath, [resolve("scripts/" + script + ".mjs")], {
    cwd, stdio: "pipe", encoding: "utf8"
  });
  assert.match(run("setup"), /Created/);
  const config = JSON.parse(await readFile(local, "utf8"));
  config.ownerUsername = "Owner";
  config.llm.openai.apiKey = "private-test-value";
  await writeFile(local, JSON.stringify(config));
  assert.match(run("setup"), /Keeping/);
  const output = run("doctor");
  assert.doesNotMatch(output, /private-test-value/);
  assert.match(output, /Configuration OK/);
  assert.match(output, /openai/);
  const memory = await openMemory(await loadConfig(local), join(cwd, "data"));
  memory.area("overworld");
  memory.data.location = { at: Date.now(), snapshot: { dimension: "overworld", x: 15, y: 64, z: 8 } };
  await memory.save();
  const known = run("doctor");
  assert.match(known, /1 dimension recorded\./);
  assert.match(known, /Last dimension overworld known chests 0 structures 0/);
  assert.doesNotMatch(known, /private-test-value/);
  await writeFile(memory.file, "damaged");
  assert.throws(() => run("doctor"), error => /Cannot read world memory/.test(error.stderr));
  assert.equal(await readFile(memory.file, "utf8"), "damaged");
});

test("invalid addresses, impossible owners and malformed config fail clearly", async t => {
  const { local } = await setup(t);
  await writeFile(local, '{"llm": {"apiKey": private-test-value}}');
  await assert.rejects(loadConfig(local), e => !e.message.includes("private-test-value"));
  for (const port of [99999, 0, "x", -1, 0.1]) {
    await writeFile(local, JSON.stringify({ minecraft: { port } }));
    await assert.rejects(loadConfig(local), /port/);
  }
  const config = await loadConfig("config/config.example.json");
  assert.throws(() => validateConfig(config), /ownerUsername/);
  config.ownerUsername = "alex_bot";
  assert.throws(() => validateConfig(config), /different names/);
  config.ownerUsername = "Owner";
  config.minecraft.host = "https://example.com";
  assert.throws(() => validateConfig(config), /hostname/);
});

test("journal exports only the selected world and keeps saved text inside the JSON block", async t => {
  const { local, cwd } = await setup(t);
  const config = { minecraft: { username: "Alex", host: "localhost", port: 23456 },
    ownerUsername: "Owner", llm: { openai: { apiKey: "private-test-value" } } };
  await writeFile(local, JSON.stringify(config));
  const memory = await openMemory(config, join(cwd, "data"));
  const label = "Map </script> and <ore> $&";
  memory.area("overworld").current = { label };
  memory.area("the_nether");
  await memory.save();
  const output = execFileSync(process.execPath, [resolve("scripts/journal.mjs")], { cwd, encoding: "utf8" });
  assert.match(output, /journal\.html/);
  const html = await readFile(join(cwd, "data/journal.html"), "utf8");
  assert.doesNotMatch(html, /private-test-value|Map <\/script>|\/\*SNAPSHOT\*\//);
  const payload = JSON.parse(html.match(/id="snapshot">([\s\S]*?)<\/script>/)[1]);
  assert.equal(payload.data.dimensions.overworld.current.label, label);
  assert.deepEqual(Object.keys(payload.data.dimensions), ["overworld", "the_nether"]);
  assert.match(html, /default-src 'none'/);
});
