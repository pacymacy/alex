import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openMemory } from "../../src/runtime/memory.js";
import { startJournalServer } from "../../src/journal/server.js";

test("the optional journal serves one changing file over read-only loopback, without exposing other files", async t => {
  const dir = await mkdtemp(join(tmpdir(), "alex-journal-"));
  const memory = await openMemory({ minecraft: { username: "Alex", host: "localhost", port: 23456 } }, dir);
  memory.area("overworld");
  await memory.save();
  const { url, server } = await startJournalServer(memory.file);
  t.after(async () => {
    server.close();
    await rm(dir, { recursive: true, force: true });
  });
  assert.equal(server.address().address, "127.0.0.1");
  const response = await fetch(url);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.match(await response.text(), /connect-src 'self'/);
  const read = async () => (await fetch(url + "/memory.json")).json();
  assert.equal((await read()).data.deaths, 0);
  memory.data.deaths++;
  await memory.save();
  assert.equal((await read()).data.deaths, 1);
  assert.equal((await fetch(url + "/config/config.local.json")).status, 404);
  assert.equal((await fetch(url, { method: "POST" })).status, 405);
  assert.equal((await fetch(url, { headers: { "Sec-Fetch-Site": "cross-site" } })).status, 403);
  await writeFile(memory.file, "{");
  assert.equal((await fetch(url + "/memory.json")).status, 503);
});
