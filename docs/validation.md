# Development and validation

## Reproduce the checks

Use a clean checkout, Node 24 (or Node 22.13+ on the 22 line) and `npm ci`. Run commands at the repository root. Tests use disposable directories, a synthetic bot identity and loopback ports. No Minecraft credentials or model keys are needed.

| Command | Coverage |
| --- | --- |
| `npm run check` | Parse every JavaScript file under `src`, `scripts` and `test`. |
| `npm run lint` | Run ESLint with separate rules for browser and Node globals, including undefined variables, unreachable paths and unchecked shadowing. |
| `npm run scan:secrets` | Check tracked text for several common model API key patterns. This is a limited heuristic. |
| `npm run test:scenarios` | Run the seven original deterministic gameplay scenarios with their updated prerequisites. |
| `npm test` | Run the scenarios plus Node tests for decisions, storage, memory, setup, survival and provider behavior. |
| `npm run test:integration` | Join scripted Minecraft Java 1.20.4, 1.21.4 and 1.21.8 servers as a real Mineflayer client and test the optional journal reader. Requires local socket and subprocess permissions. |
| `npm run verify` | Run syntax, lint, secret, scenario, unit and integration checks and build the demo journal. |
| `npm run test:field -- 4` | Start empty on grass with four soil layers, water, trees and no exposed stone, food or ores. Set the depth from one to six. Allow up to eight minutes. |
| `npm run test:cave -- --snapshot` | Equip a miner at the surface, then require a workshop in solid rock, two branch endpoints and a navigable return trip. Save `data/soak-memory-cave.json`. |
| `npm run test:expedition -- --snapshot` | Start at a supplied base, dig toward a sealed diamond vein near Y −40, climb back and craft a diamond pickaxe. Save `data/soak-memory-diamond.json`. |
| `npm run test:expedition -- --challenge --snapshot` | Repeat with pickaxe wear, a disconnect at step 24, two hunger events and a food shortage at step 48. Save `data/soak-memory-diamond-challenge.json`. Allow up to 25 minutes. |
| `npm run test:foundation` | Supply materials on uneven ground. Require a completed shelter and gate, remove a floor block and verify the repair against the world. |
| `npm run soak -- 14 --challenge --snapshot` | Run for 14 real minutes with scripted disturbances and export the final test memory. The first disturbance is at minute eight. |
| `npm run journal -- --demo` | Generate an offline report from the fast simulation. Open a saved `data/soak-memory.json` with its file picker to examine the protocol run. |

## What the tests establish

The fast simulation feeds world changes back into the real planner. It accounts for Minecraft recipe costs using `minecraft-data` and verifies progress from an empty inventory to a workshop, lit shelter, armor, food and diamond pickaxe in a resource-rich world. Separate cases exercise obstacles, depleted equipment, cooldowns, inventory loss and returning to a saved project. Movement, elapsed time and drops are simplified.

The loopback fixture runs the actual CLI in a child process. The client must spawn, observe blocks and mobs, choose targets, pathfind, dig, place, equip, use inventory windows, answer owner commands and save state. The fixture accepts predicted inventory clicks, provides drops, supplies smelting results and sends deliberate changes in time, hunger, mobs or blocks. A dedicated test closes the shelter gate, places a zombie outside, removes it and requires Alex to walk back out.

The field test requires a stone pickaxe, installed chest and furnace, harvested crops, bread and torches. Its first two grass blocks yield seeds and wheat ripens every 90 seconds. It supplies no coal. Use `npm run test:field -- 4 --dry` to remove the pond and require a harvest on dry soil. A separate garden test exercises bone meal with accelerated crop growth.

The expedition starts with a workshop, supplies, metal armor and tools. In the harder variant the fixture deducts one point of durability per completed pickaxe dig. It restores the world, pack and position after a forced connection loss. Alex has to recover its project from disk. Hunger and food loss are scripted. The check requires a second trip, two meals, a lit and passable route, a return to base and a recorded diamond pickaxe.

The full set of client behaviors runs against 1.20.4. The 1.21.4 and 1.21.8 compatibility cases check equipment, spruce plank recipes, crafting, chest installation and an owner query. Pass `--version=1.21.4` or `--version=1.21.8` to the duration test to try another supported fixture. Snapshots for those versions include the version in the filename. Other game versions may behave differently.

The duration test prints a JSON report every minute and at shutdown. The process fails on unexpected exit or an unresponsive action loop. Look at `stats.ok`, `stats.failed`, `stats.reasons`, the chest and equipment records, milestones and repair counts. Successful waits are excluded from `stats.ok`. Console action counts include sampled waits. A zero exit code alone says nothing about whether a particular project finished.

The challenge removes a shelter block, switches to night, introduces a zombie, pauses and resumes work, adds a surplus stack and restores nearby resources. It repeats that cycle at 90-second intervals between events. Longer runs also request a torch stockpile and remove selected pack items to exercise recovery. That loss is separate from the respawn integration test.

The reconnect test drops an established socket, accepts a second login and checks the pause state, a saved waypoint and resumed work. Separate tests check the server kick, shutdown and retry limits.

The recovery test forces a death and respawn away from the original position, clears the pack and sends two item entities. The client must walk back for the lost iron pickaxe, ignore a gold ingot and wait for an inventory update before counting the pickup. A planner test checks retained items and partial stacks.

The idle checkpoint test advances a minute in one-second increments. It verifies four distinct saved wait counters, then changes inventory, health and the current project inside the delay window. Each change must reach disk. A final explicit save must include the latest wait counter.

These fixtures do not model full vanilla server rules, terrain generation, mob AI, combat damage, claim plugins, authentication or real network lag. No successful test guarantees survival on a particular seed. Provider tests use stubbed requests and do not assess the quality of a live model.

### Optional journal browser test

The browser checks use a separate Playwright install. If you have Chromium, set `CHROMIUM_PATH` to its executable and skip the browser installation command.

```sh
npm install --prefix .local-test --ignore-scripts playwright@1.62.1
npm exec --prefix .local-test -- playwright install chromium
npm run test:journal
```

This tests the four tabs at 1440, 820, 640, 390 and 320 pixels. It checks for overflow, duplicate IDs, double-counted equipment, item filters, history, file imports, dimension changes, selecting route steps, pause and refresh. Browser network access is disabled. A stub supplies the second live snapshot. The integration suite tests the real read-only HTTP server.

### Optional independent pickup test

The following trial uses the open-source Flying Squid 1.12.0 server on loopback. Install it separately to keep the runtime dependency tree unchanged.

```sh
npm install --prefix .local-test --ignore-scripts --no-audit flying-squid@1.12.0
npm run test:independent
```

This creates a temporary survival world with several oak trunks and an empty inventory. Alex receives a four-log supply target. Flying Squid controls block breaking, drop entities, movement updates and collection. The test compares the server inventory to the saved journal and checks that Alex recorded the request as complete. It does not evaluate crafting. Flying Squid is a separate server implementation and can print sound-packet or deprecation warnings on this version.

## Selected runs on December 29, 2026

These are observations from individual runs on this branch. Timing depends on the machine and the fixture. The field, construction, cave, expedition and pickup checks used Minecraft Java protocol 1.20.4, a local planner and no model key.

`npm run verify` passed on Node 22.24.0 and 24.22.3 at `653788a`. After the preflight update in `99f7e06`, a fresh GitHub checkout passed the same checks on Node 24 and the scenarios and unit tests passed again on Node 22. Each full run passed seven scenarios, 104 unit tests and 37 integration tests. Eight timing-sensitive client cases also passed in four consecutive runs. They cover owner cancellation and stock targets, threat interruption, respawn pickup, shelter gates, thunderstorms, shield use and delayed item metadata.

The optional journal browser checks passed at all five widths. A separate install with `npm ci --omit=dev --ignore-scripts` loaded the gameplay modules, preserved an isolated local configuration, verified the 37-minute save and exported its journal. The preflight summary correctly counted one chest and six structures.

| Run | Starting conditions and result |
| --- | --- |
| Field, six soil layers (`662a78c`) | Started empty, descended a 15-step quarry and finished with a stone pickaxe, installed chest and furnace, bread and torches. 203 seconds, 113 successful actions, zero failures. |
| Dry field, four soil layers (`653788a`) | Started without water, harvested six wheat and ended with two loaves and eight torches. 191 seconds, 108 successful actions, zero failures. |
| Uneven foundation (`653788a`) | Completed a gated shelter, then replaced a removed floor block. All 49 planned positions matched. 66 seconds, 54 successful actions, zero failures. |
| Cave Dweller (`662a78c`) | Dug the workshop and both branches, then revisited both endpoints and the surface exit by waypoint. 124 seconds, 107 successful autonomous actions before the three owner-directed trips, zero failures. |
| Diamond challenge (`8e929c8`) | Rejoined after the connection loss, went back for food, returned to the same mine and crafted a diamond pickaxe at camp. 741 seconds, 469 successful actions, zero failures, one dig cancelled by the disconnect. |
| Flying Squid pickup (`653788a`) | The independent server and journal both showed four oak logs after four digs. This trial covered pickup only. |

The diamond challenge took two trips, 311 digs and 17 torches on a 103-step route from Y 64 to Y −39. An earlier run before recipe batching took the same 741 seconds. The client made ten crafts in both runs. Batching cut the number of crafting decisions from ten to seven and total window openings from twelve to nine. The test stops as soon as the pickaxe is observed at base.

[View the completed expedition in the journal](expedition.png). The selected step is a torch at Y −33. The shelter, nearby facilities and prior survey record were provided at the start of this test.

### Duration tests

Each row comes from the final report of a separate `--challenge` run. The build column identifies the branch revision used when it started. Runs overlapped and used separate temporary worlds. Successful actions exclude waits. Repairs count only when the replacement block in the world agrees with the recorded plan. Timeouts count as failures even if Alex later succeeds.

| Build | Java protocol | Minutes | Successful actions | Timeouts | Repairs / breaks | Completed trail lights |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| `0ac2b46` | 1.20.4 | 126 | 806 | 148 | 14 / 14 | 1 / 5 |
| `d2a652c` | 1.21.4 | 110 | 776 | 1 | 12 / 12 | 5 / 5 |
| `ffd5bec` | 1.21.8 | 77 | 611 | 2 | 8 / 8 | 5 / 5 |
| `be3c7b5` | 1.20.4 | 56 | 527 | 1 | 6 / 6 | 5 / 5 |
| `bd6b60c` | 1.21.8 | 37 | 439 | 0 | 4 / 4 | 5 / 5 |
| `8a5ec86` | 1.21.4 | 24 | 339 | 2 | 2 / 2 | 5 / 5 |
| `653788a` | 1.20.4 | 9 | 277 | 0 | 1 / 1 | 1 / 5 |

The nine-minute check ended with all 24 sectors mapped and one trail light built. It finished before the stock request and inventory loss events. The 24-minute check reached the stock request and completed it.

The 126-minute run exposed a repeated failure when trying to place torches on two-block pillars from flat ground. All 148 timeouts were in that step. Commit `e70900a` shortened the posts by one block, and a dedicated integration case now verifies the placement angle. The later runs used the shorter posts. Occasional travel and mining timeouts still occurred. These tests are evidence of progress and recovery under the scripted conditions. The mob fixture does not simulate combat damage.

The four runs lasting 37 to 110 minutes totalled 280 client minutes. They recorded 2,353 successful actions, four timeouts (three surveys and one trip for wood), all 30 shelter repairs and no deaths. The fixture removed pickaxes, food supplies and torches from the pack in each run. Each client retrieved bread, a stone pickaxe and torches, crafted a replacement iron pickaxe and replenished the emergency kit. All four saved worlds loaded in the journal and showed 24 mapped sectors, a completed 24-torch request, iron armor, a shield and a restocked chest.

## Where to change behavior

| Module | Responsibility |
| --- | --- |
| `src/index.js`, `src/runtime/session.js` | Startup, shutdown, event handling, interruption and serialized decisions |
| `src/runtime/autonomy.js`, `objectives.js` | Project priority, completion, result tracking and retry limits |
| `src/runtime/production.js`, `storage.js`, `stock.js` | Recipe dependencies, withdrawal, stockpiling and recovery supplies |
| `src/runtime/resources.js`, `quarry.js`, `prospect.js`, `expedition.js`, `cave.js` | Surveying, stone collection, access stairs, deep mining trips and branches |
| `src/runtime/connection.js`, `ledger.js` | Connection retry limits and observed item changes |
| `src/runtime/builds.js`, `entrance.js`, `bed.js` | Shelter, trail lights, gates and furnishings |
| `src/runtime/garden.js`, `grove.js`, `recovery.js` | Crop cycles, tree replanting and item recovery |
| `src/minecraft/` | Mineflayer actions, observations, movement constraints and server-side result checks |
| `src/runtime/memory.js`, `waypoints.js` | World identity, validation, migration and ordered atomic writes |
| `src/runtime/commands.js`, `src/llm/` | Owner controls and optional model planning |
| `src/journal/` | Shared local report, offline renderer and optional read-only live reader |
| `test/support/` | Simulation and protocol fixtures |

Add a planning case for each new objective and a protocol test for new server interactions. Prefer a postcondition that can be observed through the client. A recipe proposal, attempted transfer or completed navigation alone does not establish that an item changed hands.
