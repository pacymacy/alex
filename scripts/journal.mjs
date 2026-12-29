import { writeFile, mkdir } from "node:fs/promises";
import { loadConfig } from "../src/config.js";
import { worldPath, dimensionOf, point } from "../src/runtime/memory.js";
import { inventorySnapshot } from "../src/minecraft/inventory.js";
import { supplyReport } from "../src/runtime/targets.js";

import { journalPage, readSnapshot, startJournalServer } from "../src/journal/server.js";

const args = process.argv.slice(2);
const source = args.find(arg => arg !== "--live");
const live = args.includes("--live");
const demo = source === "--demo";
async function snapshot() {
  if (demo) {
    const { simulation } = await import("../test/support/simulation.js");
    const { recordSurvey } = await import("../src/runtime/resources.js");
    const sim = simulation({ dirt: 52 });
    const { state, bot } = sim;
    sim.seed();
    for (let i = 0; i < 350; i++) {
      const [action] = sim.step().actions;
      if (action.type === "survey") recordSurvey(bot, state.area, action.sector);
      if (Object.keys(state.area.sectors ?? {}).length >= 11) break;
    }
    const dimension = dimensionOf(bot);
    state.area.targets = supplyReport(bot, state, inventorySnapshot(bot));
    return {
      demo: true, at: Date.now(),
      data: {
        version: 1, deaths: 0, waypoints: state.waypoints,
        location: { snapshot: { ...point(bot.entity.position), dimension, health: bot.health, food: bot.food } },
        dimensions: { [dimension]: state.area }, inventory: { snapshot: inventorySnapshot(bot) }
      }
    };
  }
  return readSnapshot(worldPath(await loadConfig(source)));
}

async function main() {
  if (live) {
    if (demo) throw new Error("Use --demo for an offline example or --live for the selected world.");
    const { server, url } = await startJournalServer(worldPath(await loadConfig(source)));
    console.log("Read-only local journal at " + url + ". Use Ctrl+C to stop.");
    for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => server.close());
    return;
  }
  const html = await journalPage(await snapshot());
  await mkdir("data", { recursive: true });
  const path = demo ? "data/journal-demo.html" : "data/journal.html";
  await writeFile(path, html, { mode: 0o600 });
  console.log("Wrote " + path + ". Open this local file in your browser.");
}

try {
  await main();
} catch (error) {
  console.error(error.code === "ENOENT" ? "No world memory. Start Alex first, or run npm run journal -- --demo." : error.message);
  process.exitCode = 1;
}
