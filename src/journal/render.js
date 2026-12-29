"use strict";

const byId = id => document.getElementById(id);
const readable = name => String(name || "—").replaceAll("_", " ");
const format = name => readable(name).replace(/^./, c => c.toUpperCase());
const date = ts => ts ? new Date(ts).toLocaleString(undefined, {
  month: "short", day: "numeric", hour: "2-digit", minute: "2-digit"
}) : "Unrecorded";
const coord = p => [p.x, p.y, p.z].map(Math.floor).join(", ");
const sum = counts => Object.values(counts).reduce((a, b) => a + b, 0);
const sorted = counts => Object.entries(counts).sort((a, b) => b[1] - a[1]);
const empty = text => element("p", text, "meta");

let snapshot;
let ledger = [];
let changeLimit = 8;
let selectedPlace;
let paused = false;

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function svg(tag, attributes = {}) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [k, v] of Object.entries(attributes)) node.setAttribute(k, v);
  return node;
}

function row(...cells) {
  const line = element("div", undefined, "row");
  for (const cell of cells) line.append(cell instanceof Node ? cell : element("span", cell));
  return line;
}

function fill(id, rows, message = "Nothing recorded yet.") {
  byId(id).replaceChildren(...(rows.length ? rows : [empty(message)]));
}

function metric(label, count, max, accent) {
  const node = element("div", undefined, "metric");
  node.append(element("span", label), element("strong", count == null ? "—" : count + (max ? " / " + max : "")));
  const meter = element("div", undefined, "meter");
  meter.style.setProperty("--accent", accent);
  const fraction = max ? count / max : count > 0 ? 1 : 0;
  for (let i = 0; i < 10; i++) meter.append(element("i", "", i < fraction * 10 ? "lit" : ""));
  if (max) node.append(meter);
  return node;
}

function mineRoutes(area) {
  const mine = area.mine?.purpose === "diamond" ? "Diamond mine" : "Prospecting mine";
  const routes = [[area.mine, mine], [area.quarry, "Stone quarry"], [area.cave, "Cave access"]];
  for (const [name, path] of Object.entries(area.cave?.branches ?? {})) {
    routes.push([path, format(name)]);
  }
  return routes.filter(([site]) => site);
}

function renderMap(area, dimension, here) {
  const places = [];
  if (here) places.push({ ...here, label: "Alex", color: "#b5482a" });
  for (const [name, wp] of Object.entries(snapshot.data.waypoints)) {
    if (wp.dimension === dimension) places.push({ ...wp, label: format(name), color: "#214239" });
  }
  for (const build of area.structures) places.push({ ...build, color: "#2b7856" });
  for (const [site, name] of mineRoutes(area)) {
    places.push({ ...site.entrance, label: name + " entrance", color: "#775246" });
    const end = site.route.at(-1);
    if (end) places.push({ ...end, label: name + " face", color: "#775246" });
  }
  for (const station of [...area.stations, ...area.chests]) {
    places.push({ ...station, label: format(station.name), color: "#b66b19" });
  }
  for (const plot of area.garden ?? []) places.push({ ...plot, label: format(plot.crop), color: "#648436" });
  for (const plot of area.grove ?? []) places.push({ ...plot, label: format(plot.sapling), color: "#42824c" });
  for (const p of area.resources.slice(0, 10)) places.push({ ...p, label: format(p.name), color: "#386d97" });
  const sectors = Object.values(area.sectors ?? {});
  const routes = mineRoutes(area);
  const steps = routes.flatMap(([site]) => site.route);
  byId("survey").textContent = !sectors.length && steps.length
    ? steps.length + " tunnel steps mapped" : sectors.length + " / 24 sectors mapped";
  const points = [...places, ...sectors, ...steps];
  if (!points.length) {
    fill("map", [], "No map data yet.");
    byId("location").replaceChildren();
    byId("places").replaceChildren();
    return;
  }
  const map = svg("svg", { viewBox: "0 0 572 320", role: "img", "aria-label": "Recorded block positions, north up" });
  const xs = points.map(p => p.x);
  const zs = points.map(p => p.z);
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
  const cz = (Math.min(...zs) + Math.max(...zs)) / 2;
  const scale = Math.min(20, 485 / Math.max(1, Math.max(...xs) - Math.min(...xs)),
    248 / Math.max(1, Math.max(...zs) - Math.min(...zs)));
  const x = p => 286 + (p.x - cx) * scale;
  const y = p => 160 + (p.z - cz) * scale;
  const step = 2 ** Math.ceil(Math.log2(23 / scale));
  function line(x1, y1, x2, y2, stroke) {
    map.append(svg("line", { x1, y1, x2, y2, stroke }));
  }
  function text(str, tx, ty) {
    const label = svg("text", { x: tx, y: ty });
    label.textContent = str;
    map.append(label);
  }
  for (let i = -14; i <= 14; i++) {
    const xv = (Math.round(cx / step) + i) * step;
    const zv = (Math.round(cz / step) + i) * step;
    const xx = x({ x: xv });
    const yy = y({ z: zv });
    line(xx, 0, xx, 320, xv === 0 ? "#a5bba8" : "#d9e3d6");
    line(0, yy, 572, yy, zv === 0 ? "#a5bba8" : "#d9e3d6");
    if (i % 3 === 0 && xx > 20 && xx < 545) text(xv, xx + 2, 312);
    if (i % 3 === 0 && yy > 12 && yy < 294) text(zv, 7, yy - 3);
  }
  for (const sector of sectors) {
    map.append(svg("circle", { cx: x(sector), cy: y(sector), r: Math.max(5, scale * 8), fill: "#88b186", opacity: 0.18 }));
    map.append(svg("circle", { cx: x(sector), cy: y(sector), r: 2, fill: "#7b9a7b" }));
  }
  for (const [site] of routes) {
    if (!site.route.length) continue;
    const path = [site.entrance, ...site.route];
    map.append(svg("polyline", { points: path.map(p => x(p) + "," + y(p)).join(" "),
      fill: "none", stroke: "#775246", "stroke-width": 2, "stroke-dasharray": "4 3" }));
  }
  map.append(svg("path", { d: "M544 16L537 33L544 29L551 33Z", fill: "#244a40" }));
  text("N", 541, 46);
  const ring = svg("circle", { r: 12, stroke: "#224638", "stroke-width": 1.8, fill: "none", "pointer-events": "none" });
  const chips = [];
  const placeId = p => [dimension, p.label, coord(p)].join("|");
  function select(index) {
    const p = places[index];
    selectedPlace = index === 0 && here ? undefined : placeId(p);
    ring.setAttribute("cx", x(p));
    ring.setAttribute("cy", y(p));
    byId("location").replaceChildren(element("strong", p.label), element("code", "X, Y, Z   " + coord(p)));
    chips.forEach((chip, i) => chip.setAttribute("aria-pressed", i === index));
  }
  places.forEach((p, index) => {
    const dot = svg("rect", { x: x(p) - 6, y: y(p) - 6, width: 12, height: 12,
      fill: p.color, stroke: "white", "stroke-width": 1.5, rx: 2, "data-index": index });
    const title = svg("title");
    title.textContent = p.label + " · " + coord(p);
    dot.append(title);
    dot.addEventListener("click", () => {
      select(index);
      chips[index].scrollIntoView({ block: "nearest" });
    });
    map.append(dot);
    const chip = element("button", p.label);
    chip.style.setProperty("--dot", p.color);
    chip.addEventListener("click", () => select(index));
    chips.push(chip);
  });
  map.append(ring);
  byId("map").replaceChildren(map);
  byId("places").replaceChildren(...chips);
  if (places.length) select(Math.max(0, places.findIndex(p => placeId(p) === selectedPlace)));
  else byId("location").replaceChildren(empty("Surveyed terrain"));
}

function buildingModel(build) {
  const art = svg("svg", { viewBox: "-56 -60 112 106", "aria-hidden": true });
  const blocks = [...build.blocks].sort((a, b) => (a.y - b.y) || (a.z + a.x - b.z - b.x));
  for (const block of blocks) {
    const x = (block.x - build.x - (block.z - build.z)) * 10;
    const y = (block.x - build.x + block.z - build.z) * 5 - (block.y - build.y) * 10 + 11;
    const group = svg("g", { transform: "translate(" + x + " " + y + ")",
      opacity: (block.confirmed ?? (build.status === "complete")) ? 1 : 0.18 });
    const faces = block.name === "torch" ? ["#ffcf52", "#d78029", "#985024"] :
      block.name?.endsWith("planks") ? ["#ebca8b", "#c89257", "#905e37"] : ["#b2c2b5", "#879a91", "#556f66"];
    group.append(
      svg("path", { d: "M0 -10L10 -5L0 0L-10 -5Z", fill: faces[0], stroke: "#52665a", "stroke-width": 0.4 }),
      svg("path", { d: "M0 0L-10 -5V5L0 10Z", fill: faces[1], stroke: "#52665a", "stroke-width": 0.4 }),
      svg("path", { d: "M0 0L10 -5V5L0 10Z", fill: faces[2], stroke: "#52665a", "stroke-width": 0.4 })
    );
    art.append(group);
  }
  return art;
}

function renderBuilds(builds, routes) {
  const completed = builds.filter(build => build.status === "complete").length +
    routes.filter(([site]) => ["complete", "finished"].includes(site.status)).length;
  byId("build-count").textContent = completed + " complete";
  function projectFor(build) {
    const project = element("div", undefined, "project");
    const info = element("div");
    const bar = element("progress");
    bar.max = build.blocks.length;
    bar.value = build.confirmed;
    bar.setAttribute("aria-label", build.label);
    info.append(element("strong", build.label), bar,
      element("span", build.confirmed + " / " + bar.max + " blocks · " + format(build.status), "meta"),
      element("code", coord(build)));
    if (build.gate) info.append(element("span", format(build.gate.name) + (build.gate.open ? " open" : " closed"), "meta"));
    if (build.bed) info.append(element("span", format(build.bed.name) + " · Nights slept " + build.bed.nights, "meta"));
    project.append(buildingModel(build), info);
    return project;
  }
  const isLight = build => build.id.startsWith("beacon_") && build.status === "complete";
  const lights = builds.filter(isLight);
  const entries = builds.filter(b => !isLight(b)).map(projectFor);
  if (lights.length > 1) {
    const extra = element("details");
    extra.open = Boolean(byId("builds").querySelector("details[open]"));
    extra.append(element("summary", lights.length + " completed trail lights"), ...lights.map(projectFor));
    entries.push(extra);
  } else entries.push(...lights.map(projectFor));
  fill("builds", entries, "No blueprints recorded yet.");
}

function renderLedger() {
  const search = byId("filter").value.trim().toLowerCase().replaceAll("_", " ");
  const table = element("table");
  const heading = element("tr");
  for (const text of ["Item", "Pack", "Worn", "Chests", "Total"]) heading.append(element("th", text));
  table.append(heading);
  const rows = ledger.filter(([item]) => format(item).toLowerCase().includes(search));
  for (const [item, carried, worn, stored] of rows) {
    const tr = element("tr");
    const name = element("td");
    const jump = element("button", format(item), "jump");
    jump.addEventListener("click", () => {
      byId("change-filter").value = readable(item);
      changeLimit = 8;
      renderChanges();
      document.querySelector('[data-tab="history"]').click();
      byId("change-filter").focus({ preventScroll: true });
      window.scrollTo(0, 0);
    });
    name.append(jump);
    tr.append(name);
    for (const value of [carried, worn, stored, carried + worn + stored]) tr.append(element("td", value));
    table.append(tr);
  }
  fill("ledger", rows.length ? [table] : [], "No matching items.");
}

function renderChanges() {
  const search = byId("change-filter").value.trim().toLowerCase().replaceAll("_", " ");
  const area = snapshot.data.dimensions[byId("dimension").value];
  const matches = (area.changes ?? []).filter(entry => {
    const words = [entry.type, ...Object.keys(entry.items), ...Object.keys(entry.gear)];
    for (const pair of Object.values(entry.gear)) words.push(pair.previous, pair.next);
    return words.some(word => readable(word).toLowerCase().includes(search));
  });
  fill("changes", matches.slice(0, changeLimit).map(entry => {
    const block = element("div", undefined, "detail");
    const label = entry.type === "inventory" ? "Inventory update" : format(entry.type);
    const title = label + (entry.count > 1 ? " × " + entry.count : "");
    const result = ["OK", "OBSERVED"].includes(entry.code) ? "" : " · " + format(entry.code.toLowerCase());
    block.append(element("strong", title + result), empty(date(entry.at) + " · " + coord(entry)));
    const amounts = element("div", undefined, "deltas");
    for (const [item, n] of sorted(entry.items)) {
      amounts.append(element("span", (n > 0 ? "+" : "−") + Math.abs(n) + " " + readable(item), n > 0 ? "gain" : "cost"));
    }
    for (const [slot, pair] of Object.entries(entry.gear)) {
      amounts.append(element("span", format(slot) + " · " + readable(pair.previous ?? "empty") +
        " → " + readable(pair.next ?? "empty"), "gear-change"));
    }
    block.append(amounts);
    return block;
  }), search ? "No matching changes in the recent history." : "No inventory changes recorded yet.");
  byId("more").hidden = matches.length <= changeLimit;
}

function renderGoals(report) {
  byId("goal-lists").hidden = !report;
  const ring = byId("target-ring");
  ring.replaceChildren();
  ring.hidden = !report;
  if (!report) {
    byId("profile").textContent = "Progress unavailable";
    byId("goal-progress").textContent = "No saved target counts yet";
    return;
  }
  byId("profile").textContent = format(report.profile) + " · Last observation";
  let total = 0;
  let reached = 0;
  for (const group of ["pack", "tools", "home", "kit"]) {
    const list = report[group];
    const score = list.filter(goal => goal.have >= goal.need).length;
    total += list.length;
    reached += score;
    byId(group + "-total").textContent = score + " / " + list.length + " met";
    fill(group + "-goals", list.map(({ label, have, need, base }) => {
      const card = element("div", undefined, "goal-row");
      const status = have >= need ? "Met" : "Need " + (need - have);
      card.append(element("strong", label), element("span", status, have >= need ? "met" : "pending"));
      const bar = element("progress");
      bar.max = need || 1;
      bar.value = need ? Math.min(need, have) : 1;
      bar.setAttribute("aria-label", label);
      card.append(bar, element("code", have + " / " + need));
      if (base) card.append(element("small", base + " in storage"));
      return card;
    }));
  }
  byId("goal-progress").textContent = reached + " of " + total + " goals met";
  const fraction = total ? reached / total : 0;
  ring.style.setProperty("--progress", Math.round(fraction * 360) + "deg");
  ring.append(element("strong", Math.round(fraction * 100) + "%"));
}

function render() {
  const dimension = byId("dimension").value;
  const data = snapshot.data;
  const area = data.dimensions[dimension];
  const here = data.location?.snapshot?.dimension === dimension ? data.location.snapshot : null;
  const inv = data.inventory?.snapshot ?? { items: {}, equipment: {}, tools: [] };
  const stats = area.stats ?? {};
  const goal = area.current;
  renderGoals(area.targets);
  const order = area.stock;
  byId("target").hidden = !order;
  if (order) {
    byId("target").textContent = "Supply request · " + format(order.item) + " " +
      order.progress + " / " + order.count + (order.completedAt ? " · Completed " +
      date(order.completedAt) : order.waiting ? " · Looking for supplies" : " · In progress");
  }
  const mode = snapshot.live ? (paused ? "Paused · " : "Watching · ") : (snapshot.demo ? "Demo · " : "");
  byId("time").textContent = mode + "Saved " + date(snapshot.at);
  const controls = data.activity;
  const controlStatus = controls?.paused ? "Bot paused" : controls?.mode === "manual" ? "Manual mode"
    : controls?.autonomy === false ? "Autonomy off" : "";
  byId("project-status").textContent = [
    controlStatus ? controlStatus + " · Last project" : "Current project", controls?.safety === false ? "Safety off" : ""
  ].filter(Boolean).join(" · ");
  byId("goal").textContent = goal ? readable(goal.label) : "No project selected";
  byId("reason").textContent = goal?.why ?? "Alex will choose a project when autonomy is active.";
  byId("next").textContent = goal?.next ? readable(goal.next) : goal?.lastStep
    ? readable(goal.lastStep) + " · " + readable(goal.lastResult) : "Waiting for a decision";
  byId("metrics").replaceChildren(
    metric("Health", here?.health, 20, "#cb6046"),
    metric("Hunger", here?.food, 20, "#d7982f"),
    metric("Free slots", inv.free, 36, "#448567"),
    metric("Actions done", stats.ok ?? 0),
    metric("Deaths", data.deaths)
  );
  renderMap(area, dimension, here);
  const routes = mineRoutes(area);
  renderBuilds(area.structures, routes);
  if (!area.structures.length && routes.length) byId("builds").replaceChildren();
  for (const [site, label] of routes) {
    const { route, lights, status, entrance } = site;
    const info = element("div", undefined, "detail");
    info.append(element("strong", label + " · " + format(status)),
      empty(route.length + " steps · " + lights.length + " lights · Y " + (route.at(-1) ?? entrance).y));
    if (site.room) info.append(empty("Workshop space · " + format(site.room.status)));
    if (site.purpose === "diamond") info.append(empty("Target Y " + site.targetY + " · Trips " + (site.trips ?? 0)));
    byId("builds").append(info);
  }
  fill("gear", Object.entries(inv.equipment).map(([slot, item]) =>
    row(format(slot), element("strong", item ? format(item.name) : "Empty"), element("small", item?.uses ?? "—"))));
  fill("tools", inv.tools.map(item => row(format(item.name), item.uses + " uses")));
  const stored = {};
  fill("chests", area.chests.map(chest => {
    const detail = element("div", undefined, "detail");
    detail.append(element("strong", "Chest · " + coord(chest)));
    if (chest.merged) {
      detail.append(empty("Joined to another chest. Alex leaves this storage alone."));
      return detail;
    }
    const space = chest.free === undefined ? "" : " · " + chest.free + " free slots";
    detail.append(element("p", "Last checked " + date(chest.checkedAt) + space, "meta"));
    for (const [item, count] of sorted(chest.items)) {
      stored[item] = (stored[item] ?? 0) + count;
      detail.append(row(format(item), count));
    }
    if (!sum(chest.items)) detail.append(empty(chest.checkedAt ? "Empty" : "Unchecked"));
    return detail;
  }), "Alex has no recorded chests here.");
  // The selected hotbar stack is already counted in the pack.
  const equipped = {};
  for (const [slot, gear] of Object.entries(inv.equipment)) {
    if (slot !== "hand" && gear) equipped[gear.name] = (equipped[gear.name] ?? 0) + gear.count;
  }
  ledger = [...new Set([...Object.keys(inv.items), ...Object.keys(equipped), ...Object.keys(stored)])].sort()
    .map(item => [item, inv.items[item] ?? 0, equipped[item] ?? 0, stored[item] ?? 0]);
  renderLedger();
  renderChanges();
  fill("garden", [...(area.garden ?? []), ...(area.grove ?? [])].map(p =>
    row(format(p.crop ?? p.sapling) + (p.dry ? " (dry)" : "") + " · " + coord(p), format(p.status))));
  fill("timeline", area.history.map(entry => {
    const card = element("div", undefined, "detail");
    const steps = entry.steps + (entry.steps === 1 ? " step" : " steps");
    const failures = entry.failures + (entry.failures === 1 ? " failure" : " failures");
    card.append(element("strong", readable(entry.label) + " · " + format(entry.status)), element("p", entry.why),
      empty(date(entry.endedAt) + " · " + steps + " · " + failures));
    if (entry.lastStep) card.append(empty(readable(entry.lastStep) + " · " + readable(entry.lastResult)));
    return card;
  }));
  fill("milestones", Object.values(area.milestones).sort((a, b) => b.at - a.at).map(m => row(readable(m.label), date(m.at))));
  fill("stats", [row("Interrupted for safety", stats.safetyStops ?? 0),
    ...sorted(stats.actions ?? {}).map(([k, v]) => row(format(k), v))]);
  fill("failures", sorted(stats.reasons ?? {}).map(([k, v]) => row(format(k.toLowerCase()), v)), "No failures recorded.");
}

function load(value) {
  const dims = Object.keys(value.data.dimensions);
  if (value.data.version !== 1 || !dims.length) throw new Error("Missing session data");
  const previous = snapshot?.live && byId("dimension").value;
  snapshot = value;
  byId("dimension").replaceChildren(...dims.map(d => {
    const option = element("option", format(d.replace("minecraft:", "")));
    option.value = d;
    return option;
  }));
  const last = value.data.location?.snapshot?.dimension;
  byId("dimension").value = dims.includes(previous) ? previous : dims.includes(last) ? last : dims[0];
  render();
  byId("error").hidden = true;
}

document.querySelectorAll("nav button").forEach(button => button.addEventListener("click", () => {
  for (const tab of document.querySelectorAll("nav button")) {
    const active = tab === button;
    tab.setAttribute("aria-pressed", active);
    byId(tab.dataset.tab).hidden = !active;
  }
}));
byId("dimension").addEventListener("change", render);
byId("filter").addEventListener("input", renderLedger);
byId("change-filter").addEventListener("input", () => {
  changeLimit = 8;
  renderChanges();
});
byId("more").addEventListener("click", () => {
  changeLimit += 12;
  renderChanges();
});
byId("open").addEventListener("click", () => {
  if (!snapshot.live) return byId("file").click();
  paused = !paused;
  byId("open").textContent = paused ? "Resume updates" : "Pause updates";
  render();
  if (!paused) refresh();
});
byId("file").addEventListener("change", async event => {
  const file = event.target.files[0];
  if (!file) return;
  const previous = snapshot;
  try {
    load({ data: JSON.parse(await file.text()), at: file.lastModified });
  } catch {
    load(previous);
    byId("error").textContent = "Could not read that file. Choose an Alex world memory JSON file.";
    byId("error").hidden = false;
  }
  event.target.value = "";
});
load(JSON.parse(byId("snapshot").textContent));

let fetching = false;
async function refresh() {
  if (paused || fetching || document.hidden) return;
  fetching = true;
  try {
    const response = await fetch("/memory.json", { cache: "no-store", signal: AbortSignal.timeout(6000) });
    if (!response.ok) throw new Error();
    const next = await response.json();
    if (!paused && next.at !== snapshot.at) load(next);
    byId("error").hidden = true;
  } catch {
    byId("error").textContent = "Could not refresh. Showing the last saved snapshot and retrying shortly.";
    byId("error").hidden = false;
  } finally {
    fetching = false;
  }
}
if (snapshot.live) {
  byId("open").textContent = "Pause updates";
  document.querySelector("footer").textContent = "Read-only local view · Checks the save every three seconds. Pausing updates leaves Alex running.";
  setInterval(refresh, 3000);
  document.addEventListener("visibilitychange", refresh);
}
