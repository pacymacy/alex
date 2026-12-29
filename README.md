# Alex

Alex is a Minecraft Java survival bot built with [Mineflayer](https://github.com/PrismarineJS/mineflayer). Give it a world and Alex chooses projects, gathers supplies, builds a base and revisits unfinished work. **Autonomous play runs locally without a model key.**

Ask `!alex why` in game to see the current project, the reason for choosing it and the pending step or latest result. Try `!alex stock torch 32` to give Alex a specific supply target. It returns to its own plans when the target is met.

![Alex field journal demo showing a project, mapped resources, a shelter, trail lights and equipped armor](docs/journal.png)

## Try it without a server

Use Node.js 24, as selected by `.nvmrc`. The bot runs on Node 22 or newer. Development checks on Node 22 require 22.13 or later.

```sh
npm ci
npm run journal -- --demo
```

Open `data/journal-demo.html` in your browser. The demo uses a simulated world and the same project selector as the bot. Click a map marker, check **Goals**, look up items in **Supplies**, or explore **Activity** to see how Alex reached the current goal.

See the [mobile goals view](docs/goals.png) and the [route from a two-trip mining test](docs/expedition.png). The mine profile lets you select any recorded step and see its coordinates, including levels that overlap on the map.

## Join a world

Use a private test world where you have permission to run bots and change the terrain. Alex actively mines, harvests and builds. Back up worlds you care about. It cannot reliably tell natural terrain from player construction.

1. Run `npm run setup` after installing dependencies. This creates `config/config.local.json` once and preserves existing edits.
2. Set `ownerUsername` to your exact in-game name. Give the bot its own `minecraft.username`. Set `minecraft.host`, `minecraft.port` and `minecraft.auth`. A blank `minecraft.version` uses auto-detection.
3. For an authenticated server, set `minecraft.auth` to `microsoft` and use the bot's own Minecraft account. Follow Mineflayer's sign-in instructions on the first run. Use `offline` **only on trusted, isolated servers**. Offline player names can be impersonated.
4. For a changing LAN port, set a unique `worldId` for that save. Leave it empty for a stable server address. Use a new ID when resetting or replacing a world.
5. Check the configuration and start Alex.

```sh
npm run doctor
npm start
```

The doctor runs without joining a server or calling a model. Alex starts working as soon as it spawns. Use `!alex pause` to stop movement and automatic actions. Use `!alex resume` to continue or Ctrl+C in the terminal to save and disconnect.

For a separate config file, use `npm start -- config/second.local.json`. The doctor and journal accept the same path.

## What Alex does on its own

- **Plans from the world.** Sets a home point, scans for exposed resources, checks what it already has and chooses a feasible next step. It can choose other work while ore smelts, defer a blocked target and revisit surveyed sectors.
- **Looks after itself.** Checks hunger, hostiles, oxygen and lava. Interrupts risky work, avoids known threats along routes, tries to take cover at night and can raise an equipped shield when cornered. A safe, nearby death site can trigger a limited attempt to recover dropped items.
- **Upgrades equipment.** Works from wood through stone and iron, equips armor and a shield, tracks tool durability and can make a diamond pickaxe when it finds accessible diamonds.
- **Plans mining trips.** When scouting fails, Alex can dig a lit staircase for iron. An armored, well-supplied miner can extend it toward diamond levels, turn back when supplies run low and follow the saved route on another trip.
- **Can live underground.** The Cave Dweller profile marks a surface exit and underground home, opens a three-by-three workshop and digs two lit branches. Switch with `!alex persona set cave_dweller`.
- **Builds and repairs.** Places a crafting table, chest and furnace. It can fill shallow dips, build a lit 5 × 4 shelter, fit a gate and mark routes with trail lights. It checks the floor and each planned position and leaves unexpected blocks alone.
- **Sleeps when alone.** Can shear unnamed adult sheep, craft a bed and fit it inside its shelter. It only tries to sleep alone in the Overworld, with a closed gate and no nearby hostiles.
- **Manages supplies.** Uses recorded single chests it placed, stores surplus, withdraws materials and tries to leave a spare stone pickaxe, eight torches and three bread at base. It can harvest ripe crops, replant and start a small dry garden if there's no pond.
- **Tends trees.** Recognizes simple trunks with a canopy, collects nearby apples or saplings and can replant on the original soil away from camp.
- **Remembers progress.** Saves positions, inventory, equipment, chest snapshots, workstations, gardens, tree plots, individual building blocks, objectives, failures and milestones across restarts.
- **Recovers from network drops.** After a successful spawn, it can retry a dropped connection three times and preserve a pause. A server kick ends the session.

These are capabilities with prerequisites. Terrain, food availability, pathfinding, server rules and combat still matter. Alex can get stuck or die. The local planner has a defined set of survival projects and a bounded exploration area. It does not complete the entire game.

## Watch a session

In a second terminal, run `npm run journal -- --live` and open the loopback address it prints on that machine. The read-only page checks the selected world's save every three seconds. Pausing the page leaves Alex running.

Run `npm run journal` instead for a self-contained snapshot in `data/journal.html`. Use **Open memory** in that file to read a newer JSON save. Maps and chest contents reflect the last observation. Both HTML and JSON can reveal private base coordinates, so keep them local.

## In-game controls

Only the configured owner can issue commands. Use public chat or whisper the bot. Replies go to the owner privately by default. Some servers change the chat or whisper format.

| Command | What it does |
| --- | --- |
| `!alex status`, `!alex why`, `!alex stats` | Check health, current intent, action results and model budget |
| `!alex needs` | See unmet equipment, supply, base and exploration targets, with carried and stored amounts |
| `!alex journal`, `!alex builds`, `!alex garden` | Inspect milestones, building progress, workstations, crops and trees |
| `!alex inv`, `!alex eq`, `!alex chests` | Check pack, gear wear and last observed chest contents |
| `!alex find iron_ingot` | Look up carried, equipped and stored items or known block locations |
| `!alex log iron_ingot` | See recent item changes, including materials used for crafting or moved to chests |
| `!alex recovery` | Compare items carried before the last death with deliberate pickups in this dimension |
| `!alex stock list`, `!alex stock bread 12` | List supported targets or set a one-time request for 1–64 items |
| `!alex stock`, `!alex stock cancel` | Check or clear a request |
| `!alex wp set camp`, `!alex wp goto camp` | Remember and revisit a point in the current dimension |
| `!alex home`, `!alex come`, `!alex follow 15` | Go home, come to the visible owner or follow for up to 30 seconds |
| `!alex persona set cave_dweller` | Switch to the underground progression policy |
| `!alex persona set default` | Return to surface survival projects |
| `!alex pause`, `!alex tick`, `!alex resume` | Stop work, allow one decision or resume the loop |
| `!alex auto off`, `!alex mode auto` | Disable local projects or resume automatic play |
| `!alex goal <task>` | Use an optional configured model for a free-form task |
| `!alex save`, `!alex help` | Save now or list controls |

Append a page number to a long listing, for example `!alex inv 2`. See the [operator guide](docs/guide.md) for mode behavior, privacy, migration and troubleshooting.

## Development

```sh
npm run verify
npm run soak -- 14 --challenge --snapshot
```

Verification runs syntax checks, ESLint, a tracked-file secret scan, deterministic scenarios, unit tests, loopback integration tests and a journal demo build. The optional soak uses a real Mineflayer client against a scripted local Minecraft protocol fixture. No account or model is required. Read the [validation notes](docs/validation.md) for assumptions and results.

- [Operator guide](docs/guide.md)
- [Project structure and validation](docs/validation.md)
- [Long-term design roadmap](AUTONOMY_SURVIVAL_ROADMAP.md)
- [MIT license](LICENSE)
