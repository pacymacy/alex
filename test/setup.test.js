import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, writeFile, rm, readFile, copyFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { loadConfig, validateConfig } from "../src/config.js";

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
