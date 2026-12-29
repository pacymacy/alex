// Scripted packet acknowledgements, not a game server. The real client still
// has to choose goals, navigate, dig, place, equip and operate each window.
// The fixture accepts Mineflayer's predicted inventory clicks and supplies drops.
import minecraftData from "minecraft-data";
import itemLoader from "prismarine-item";
import nbt from "prismarine-nbt";
import { Vec3 } from "vec3";

const key = p => [p.x, p.y, p.z].join(",");
const face = [[0, -1, 0], [0, 1, 0], [0, 0, -1], [0, 0, 1], [-1, 0, 0], [1, 0, 0]];
const types = { crafting_table: [12, 10], chest: [2, 27], furnace: [14, 3] };
const drop = {
  stone: "cobblestone", grass_block: "dirt", coal_ore: "coal", iron_ore: "raw_iron",
  deepslate: "cobbled_deepslate", diamond_ore: "diamond", deepslate_diamond_ore: "diamond"
};

export function scriptedWorld(world, { seedDrops = 0, wearTools = false } = {}) {
  const { client, version } = world;
  const data = minecraftData(version);
  const Item = itemLoader(version);
  const blocks = new Map();
  const removed = new Set();
  const containers = new Map();
  const openGates = new Set();
  const inventory = Array(46).fill(null);
  let held = 36;
  let yaw = 0;
  client.on("look", packet => { yaw = packet.yaw; });
  client.on("position_look", packet => { yaw = packet.yaw; });
  let window;
  let counter = 0;
  let stateId = 0;
  const stats = { digs: 0, placed: 0, crafts: 0, opens: 0, smelts: 0, snacks: 0, gateToggles: 0 };

  function blockAt(pos) {
    return removed.has(key(pos)) ? "air" : blocks.get(key(pos)) ?? world.terrain(pos);
  }

  function setBlock(pos, name, age) {
    openGates.delete(key(pos));
    if (name === "air") {
      removed.add(key(pos));
      blocks.delete(key(pos));
    } else {
      removed.delete(key(pos));
      blocks.set(key(pos), name);
    }
    world.block(pos, name, age);
  }
  function slot(index, name, count, damage = 0) {
    inventory[index] = count > 0 ? new Item(data.itemsByName[name].id, count) : null;
    if (inventory[index] && damage) inventory[index].durabilityUsed = damage;
    world.slot(index, inventory[index]?.name, count, damage);
  }
  function give(name, count = 1) {
    let index = inventory.findIndex((i, indexInPack) => indexInPack >= 9 && indexInPack < 45 && i?.name === name && i.count + count <= i.stackSize);
    if (index < 0) index = inventory.findIndex((i, indexInPack) => indexInPack >= 9 && indexInPack < 45 && !i);
    if (index < 0) return;
    slot(index, name, (inventory[index]?.count ?? 0) + count);
  }
  function open(pos, name) {
    const [inventoryType, size] = types[name];
    const slots = containers.get(key(pos)) ?? Array(size).fill(null);
    containers.set(key(pos), slots);
    const charcoal = slots[0]?.name.endsWith("_log");
    const fuel = ["coal", "charcoal"].includes(slots[1]?.name) || slots[1]?.name.endsWith("_planks");
    if (name === "furnace" && (slots[0]?.name === "raw_iron" || charcoal) && fuel) {
      stats.smelts += slots[0].count;
      slots[2] = new Item(data.itemsByName[charcoal ? "charcoal" : "iron_ingot"].id, slots[0].count);
      slots[0] = slots[1] = null;
    }
    const windowId = counter = (counter % 99) + 1;
    window = { windowId, name, slots };
    stats.opens++;
    client.write("open_window", { windowId, inventoryType, windowTitle: nbt.comp({ text: nbt.string(name) }) });
    client.write("window_items", {
      windowId, stateId: ++stateId, carriedItem: Item.toNotch(null),
      items: [...slots, ...inventory.slice(9, 45)].map(item => Item.toNotch(item))
    });
  }
  client.on("held_item_slot", packet => { held = 36 + packet.slotId; });
  client.on("close_window", () => { window = null; });
  client.on("window_click", ({ windowId, slot: clicked, changedSlots }) => {
    const offset = windowId ? window.slots.length : 9;
    for (const { location, item } of changedSlots) {
      if (location < 0) continue;
      const changed = item ? Item.fromNotch(item) : null;
      if (windowId && location < offset) window.slots[location] = changed;
      else inventory[location - offset + 9] = changed;
    }
    if (windowId && window.name !== "crafting_table") return;
    if (clicked === 0) {
      stats.crafts++;
      if (windowId) window.slots.fill(null);
    }
    if (clicked > 0 && clicked <= (windowId ? 9 : 4)) {
      client.write("set_slot", { windowId, stateId: ++stateId, slot: 0, item: Item.toNotch(null) });
    }
  });
  client.on("block_dig", ({ location, status }) => {
    const block = blockAt(location);
    const instant = ["wheat", "short_grass", "tall_grass"].includes(block);
    if (block === "air" || (status !== 2 && !(instant && status === 0))) return;
    stats.digs++;
    const tool = inventory[held];
    if (wearTools && tool?.name.endsWith("_pickaxe") && !instant) {
      const damage = tool.durabilityUsed + 1;
      slot(held, tool.name, damage >= tool.maxDurability ? 0 : 1, damage);
    }
    setBlock(location, "air");
    if (block === "short_grass" || block === "tall_grass") {
      if (seedDrops > 0) {
        give("wheat_seeds");
        seedDrops--;
      }
      return;
    }
    give(drop[block] ?? block);
    if (block === "wheat") give("wheat_seeds", 2);
  });
  function gate(location, opening) {
    const block = blocks.get(key(location));
    if (opening) openGates.add(key(location));
    else openGates.delete(key(location));
    client.write("block_change", { location, type: data.blocksByName[block].defaultState - (opening ? 2 : 0) });
  }
  client.on("block_place", ({ location, direction }) => {
    const block = blocks.get(key(location));
    if (types[block]) return open(location, block);
    if (block?.endsWith("_fence_gate")) {
      stats.gateToggles++;
      // In the 1.20.4 block-state layout the open bit precedes powered.
      gate(location, !openGates.has(key(location)));
      return;
    }
    const item = inventory[held];
    if (block?.endsWith("_bed")) return;
    if (location.y === 63 && !block && item?.name.endsWith("_hoe") && direction === 1) {
      setBlock(location, "farmland");
      return;
    }
    if (block === "wheat" && item?.name === "bone_meal") {
      setBlock(location, "wheat", 7);
      slot(held, item.name, item.count - 1);
      return;
    }
    if (block === "farmland" && item?.name === "wheat_seeds" && direction === 1) {
      setBlock({ ...location, y: location.y + 1 }, "wheat", 0);
      slot(held, item.name, item.count - 1);
      stats.placed++;
      return;
    }
    if (!item || !data.blocksByName[item.name] || !face[direction]) return;
    const pos = new Vec3(location.x, location.y, location.z).offset(...face[direction]);
    if (blocks.has(key(pos))) return;
    if (item.name.endsWith("_bed")) {
      // The server orients beds using the yaw of the placing player.
      const facing = [1, 2, 0, 3][Math.floor(yaw / 90 + 0.5) & 3];
      const head = pos.offset(...face[2 + facing]);
      if (blocks.has(key(head))) return;
      setBlock(pos, item.name, 4 * facing + 3);
      setBlock(head, item.name, 4 * facing + 2);
    } else setBlock(pos, item.name);
    slot(held, item.name, item.count - 1);
    stats.placed++;
  });
  client.on("use_item", ({ hand }) => {
    if (hand !== 0) return;
    const item = inventory[held];
    if (!item || !data.foodsByName[item.name]) return;
    slot(held, item.name, item.count - 1);
    world.health(20, 20);
    client.write("entity_status", { entityId: client.id, entityStatus: 9 });
    stats.snacks++;
  });
  // Restore only the fixture's server-side observations. The new client
  // must recover its project and route from Alex's own memory.
  async function rejoin() {
    const last = world.position.clone();
    await world.disconnectAndRejoin();
    const next = scriptedWorld(world, { seedDrops, wearTools });
    const vec = value => new Vec3(...value.split(",").map(Number));
    for (const pos of removed) next.setBlock(vec(pos), "air");
    for (const [pos, name] of blocks) next.setBlock(vec(pos), name);
    for (const pos of openGates) next.gate(vec(pos), true);
    for (const [pos, items] of containers) next.containers.set(pos, items);
    for (const [i, item] of inventory.entries()) {
      if (item) next.slot(i, item.name, item.count, item.durabilityUsed);
    }
    Object.assign(next.stats, stats);
    world.teleport(last);
    await world.until(() => world.position.distanceTo(last) < 2);
    return next;
  }
  return { give, slot, setBlock, blockAt, blocks, containers, inventory, stats, rejoin, gate,
    get held() { return inventory[held]; } };
}
