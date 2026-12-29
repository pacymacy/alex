import { readFile, stat, writeFile, mkdir } from "node:fs/promises";
import { loadConfig } from "../src/config.js";
import { worldPath, dimensionOf, point } from "../src/runtime/memory.js";
import { inventorySnapshot } from "../src/minecraft/inventory.js";

const source = process.argv[2];
const demo = source === "--demo";
async function snapshot() {
  if (demo) {
    const { simulation } = await import("../test/support/simulation.js");
    const { recordSurvey } = await import("../src/runtime/resources.js");
    const sim = simulation({ dirt: 52 });
    const { state, bot } = sim;
    sim.seed();
    for (let i = 0; i < 250; i++) {
      const [action] = sim.step().actions;
      if (action.type === "survey") recordSurvey(bot, state.area, action.sector);
      if (Object.keys(state.area.sectors ?? {}).length >= 11) break;
    }
    const dimension = dimensionOf(bot);
    return {
      demo: true, at: Date.now(),
      data: {
        version: 1, deaths: 0, waypoints: state.waypoints,
        location: { snapshot: { ...point(bot.entity.position), dimension, health: bot.health, food: bot.food } },
        dimensions: { [dimension]: state.area }, inventory: { snapshot: inventorySnapshot(bot) }
      }
    };
  }
  const file = worldPath(await loadConfig(source));
  const data = JSON.parse(await readFile(file, "utf8"));
  if (data.version !== 1 || !Object.keys(data.dimensions ?? {}).length) throw new Error("No saved session for this world yet.");
  return { data, at: (await stat(file)).mtimeMs };
}

try {
  const values = await snapshot();
  const read = file => readFile(new URL("../src/journal/" + file, import.meta.url), "utf8");
  const [template, style, script] = await Promise.all(["index.html", "style.css", "render.js"].map(read));
  const html = template.replace("/*STYLE*/", () => style).replace("/*RENDER*/", () => script)
    .replace("/*SNAPSHOT*/", () => JSON.stringify(values).replaceAll("<", "\\u003c"));
  await mkdir("data", { recursive: true });
  const path = demo ? "data/journal-demo.html" : "data/journal.html";
  await writeFile(path, html, { mode: 0o600 });
  console.log("Wrote " + path + ". Open this local file in your browser.");
} catch (error) {
  console.error(error.code === "ENOENT" ? "No world memory. Start Alex first, or run npm run journal -- --demo." : error.message);
  process.exitCode = 1;
}
