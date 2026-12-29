// Optional browser tests. Install Playwright separately so running the bot
// requires no browser download. All page content is local to this process.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { journalPage } from "../src/journal/server.js";

const local = createRequire(resolve(process.argv[2] ?? ".local-test", "package.json"));
let chromium;
try {
  ({ chromium } = local("playwright"));
} catch (error) {
  throw new Error("Install Playwright first. See docs/validation.md.", { cause: error });
}
const html = await readFile("data/journal-demo.html", "utf8");
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, headless: true });

async function check(width) {
  const page = await browser.newPage({ viewport: { width, height: 900 }, offline: true });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("request", request => errors.push("Unexpected request to " + request.url()));
  page.setDefaultTimeout(5000);
  const id = name => page.locator("#" + name);
  const tab = name => page.locator('[data-tab="' + name + '"]').click();
  await page.setContent(html);
  const ids = await page.locator("[id]").evaluateAll(nodes => nodes.map(node => node.id));
  assert.equal(new Set(ids).size, ids.length, "Duplicate element ID");
  assert.ok(await page.locator(".metric strong").evaluateAll(nodes => nodes.every(node =>
    node.clientHeight <= Math.ceil(parseFloat(globalThis.getComputedStyle(node).lineHeight))
  )), "Metric wraps at " + width + "px");
  const sample = JSON.parse(await id("snapshot").textContent());
  const data = sample.data;
  for (const name of ["overview", "goals", "supplies", "history"]) {
    await tab(name);
    assert.ok(await id(name).isVisible());
    assert.equal(await page.evaluate(() => globalThis.document.documentElement.scrollWidth - globalThis.innerWidth), 0, name);
  }
  await tab("goals");
  assert.equal(await page.locator("#pack-goals progress").count(), 4);
  assert.match(await id("home-goals").textContent(), /Sectors mapped/);
  await tab("supplies");
  const shield = page.locator("#ledger tr").filter({ hasText: "Shield" });
  assert.deepEqual(await shield.locator("td").allTextContents(), ["Shield", "0", "1", "0", "1"]);
  await id("filter").fill("dirt");
  assert.equal(await page.locator("#ledger tr").count(), 2);
  await id("filter").fill("");
  await shield.locator("button").click();
  assert.equal(await id("change-filter").inputValue(), "shield");
  assert.match(await id("changes").textContent(), /shield/);
  await id("change-filter").fill("");
  const entries = page.locator("#changes .detail");
  const count = await entries.count();
  await id("more").click();
  assert.ok(await entries.count() > count);
  await tab("overview");
  const open = text => id("file").setInputFiles({
    name: "memory.json", mimeType: "application/json", buffer: Buffer.from(text)
  });
  const goal = await id("goal").textContent();
  await open("unreadable");
  await id("error").waitFor();
  assert.equal(await id("goal").textContent(), goal);
  const other = structuredClone(data.dimensions.overworld);
  other.current = { label: "Return to camp", lastStep: "Follow the stairs", lastResult: "OK" };
  other.lastDeath = { x: 2, y: 58, z: 7, at: sample.at, carried: { iron_pickaxe: 1, apple: 4 },
    recovered: { iron_pickaxe: 1 } };
  delete other.targets;
  await open(JSON.stringify({ ...data, activity: { paused: true }, dimensions: { ...data.dimensions, the_nether: other } }));
  await id("error").waitFor({ state: "hidden" });
  await id("dimension").selectOption("the_nether");
  assert.equal(await id("goal").textContent(), other.current.label);
  assert.equal(await id("next").textContent(), "Follow the stairs · OK");
  assert.match(await id("project-status").textContent(), /Bot paused/);
  await tab("history");
  assert.ok(await id("last-death").isVisible());
  assert.match(await id("death-position").textContent(), /2, 58, 7/);
  assert.match(await id("recovered").textContent(), /Iron pickaxeBefore 1Picked up 1/);
  assert.match(await id("recovered").textContent(), /AppleBefore 4Picked up 0/);
  await tab("goals");
  assert.match(await id("goal-progress").textContent(), /No saved target counts/);
  await tab("overview");
  assert.ok(await id("route-profile").isHidden());
  const entrance = { x: 1, y: 64, z: 1 };
  const stair = { x: 2, y: 63, z: 1 };
  const end = { x: 3, y: 62, z: 1 };
  const mine = { entrance, status: "finished", route: [stair, end], lights: [stair] };
  const quarry = { entrance, status: "digging", route: [{ ...entrance, z: 2 }], lights: [] };
  await open(JSON.stringify({ ...data, dimensions: { overworld: { ...other, mine, quarry } } }));
  await id("route-profile").waitFor();
  assert.equal(await id("depth-range").textContent(), "Y 64 → Y 62");
  assert.equal(await id("step-number").textContent(), "Step 2 / 2");
  await id("route-step").press("ArrowLeft");
  assert.equal(await id("step-number").textContent(), "Step 1 / 2 · Torch");
  assert.match(await id("location").textContent(), /2, 63, 1/);
  await id("route-step").press("Home");
  assert.equal(await id("step-number").textContent(), "Entrance");
  await id("elevation").click();
  assert.match(await id("location").textContent(), /2, 63, 1/);
  await id("route-name").selectOption({ label: "Stone quarry" });
  assert.match(await id("builds").textContent(), /1 step · 0 lights/);
  assert.equal(await id("depth-range").textContent(), "Y 64 → Y 64");
  assert.match(await id("location").textContent(), /1, 64, 2/);
  assert.equal(await page.evaluate(() => globalThis.document.documentElement.scrollWidth - globalThis.innerWidth), 0);
  await page.close();

  // Keep the live polling test deterministic. The separate HTTP tests
  // exercise the real loopback endpoint and concurrent snapshot changes.
  const live = await browser.newPage({ viewport: { width, height: 900 }, offline: true });
  live.on("pageerror", error => errors.push(error.message));
  await live.evaluate(() => {
    globalThis.fetch = async () => {
      const current = JSON.parse(globalThis.document.getElementById("snapshot").textContent);
      current.at += 1000;
      current.data.dimensions.overworld.current.label = "Return with supplies";
      return { ok: true, json: async () => current };
    };
  });
  await live.setContent(await journalPage({ ...sample, live: true }));
  await live.locator("#places button").nth(1).click();
  await live.locator("summary").click();
  await live.locator("#open").click();
  assert.match(await live.locator("#time").textContent(), /Paused/);
  await live.locator("#open").click();
  await live.getByText("Return with supplies", { exact: true }).waitFor({ timeout: 5000 });
  assert.match(await live.locator("#location").textContent(), /Home/);
  assert.ok(await live.locator("details").evaluate(node => node.open));
  assert.deepEqual(errors, []);
  await live.close();
  console.log("Journal checks passed at", width, "px");
}

try {
  for (const width of [1440, 820, 640, 390, 320]) await check(width);
} finally {
  await browser.close();
}
