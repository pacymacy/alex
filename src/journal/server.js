import { open, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { once } from "node:events";
import { validateMemory } from "../runtime/memory.js";

const readAsset = file => readFile(new URL(file, import.meta.url), "utf8");

export async function readSnapshot(file) {
  // Read through one file descriptor so a concurrent atomic save cannot pair
  // an old snapshot with a newer modification timestamp.
  const handle = await open(file, "r");
  try {
    const data = JSON.parse(await handle.readFile("utf8"));
    validateMemory(data);
    if (!Object.keys(data.dimensions).length) throw new Error("No saved session for this world yet.");
    return { data, at: (await handle.stat()).mtimeMs };
  } finally {
    await handle.close();
  }
}

export async function journalPage(snapshot) {
  const [template, style, script] = await Promise.all(["index.html", "style.css", "render.js"].map(readAsset));
  const html = template.replace("/*STYLE*/", () => style).replace("/*RENDER*/", () => script)
    .replace("/*SNAPSHOT*/", () => JSON.stringify(snapshot).replaceAll("<", "\\u003c"));
  return snapshot.live ? html.replace("default-src 'none'", "default-src 'none'; connect-src 'self'") : html;
}

// Only the selected world's snapshot is readable. There is no filesystem
// browser, command endpoint, external asset or user-configurable bind address.
export async function startJournalServer(file) {
  await readSnapshot(file);
  const server = createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer");
    const site = req.headers["sec-fetch-site"];
    if (req.headers.host !== "127.0.0.1:" + server.address()?.port ||
        (site && !["none", "same-origin"].includes(site))) {
      res.writeHead(403).end();
      return;
    }
    if (req.method !== "GET") {
      res.writeHead(405, { Allow: "GET" }).end();
      return;
    }
    if (!["/", "/memory.json"].includes(req.url)) {
      res.writeHead(404).end();
      return;
    }
    try {
      const current = { ...await readSnapshot(file), live: true };
      const json = req.url === "/memory.json";
      const content = json ? JSON.stringify(current) : await journalPage(current);
      res.setHeader("Content-Type", json ? "application/json" : "text/html; charset=utf-8");
      res.end(content);
    } catch {
      res.writeHead(503, { "Content-Type": "text/plain" }).end("World memory unavailable. Check the Alex process.");
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return { server, url: "http://127.0.0.1:" + server.address().port };
}
