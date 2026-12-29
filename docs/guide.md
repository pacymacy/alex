# Operating Alex

## First run

Install Node 22 or 24, then run `npm ci` and `npm run setup` from the repository root. Edit only `config/config.local.json`. The template is tracked. Local config files ending in `.local.json`, world memories and generated journals are ignored by Git.

A minimal local config for a trusted, isolated server looks like this.

```json
{
  "ownerUsername": "YourGameName",
  "worldId": "my-test-world",
  "minecraft": {
    "host": "127.0.0.1",
    "port": 25565,
    "username": "alex_bot",
    "auth": "offline",
    "version": ""
  },
  "llm": { "enabled": false }
}
```

Set your actual name, world ID and port. Singleplayer **Open to LAN** displays its port in chat. The host can use `127.0.0.1` when running Alex on the same machine. A server with online authentication requires `"auth": "microsoft"` and a separate account that can join the world. Server rules, allowlists and maximum player counts still apply.

Run `npm run doctor` to validate settings, the data directory and any existing world record. Then run `npm start`. To use another file, append `-- config/second.local.json` to either command. The same applies to `npm run journal`. For live viewing use `npm run journal -- --live config/second.local.json`.

A good first world has accessible trees, stone and a safe food source near spawn. Alex does best with a clear, flat building site. Start in daylight and use a separate test save. Terrain edits are real. There is no undo command or general player-claim detection.

After a successful spawn, a dropped socket or keepalive timeout can trigger three attempts to rejoin, after 3, 6 and 12 seconds. Set `autonomy.reconnectAttempts` from 0 (off) to 5. Five minutes of stable play resets the allowance. A server kick, initial connection failure, rejected login or Ctrl+C stops Alex. During a reconnect, the process keeps the owner’s pause, mode, goal and safety settings, closes the old session and observes the world again. A new process starts with your config and saved world data.

Run `npm run doctor` after switching servers or LAN ports. It checks the selected save, prints the last save time and, if available, the last dimension and number of tracked chests and structures. If an established base shows up as a new world, verify the world ID and bot account before starting.

## How a decision works

1. Alex observes the current dimension, position, gear, food and known work sites. The safety loop can interrupt an active action if a nearby threat demands it.
2. The local planner picks a project from current needs. It can change priorities when supplies, danger or daylight change. A pending furnace batch permits other work between checks.
3. Alex chooses a small concrete action. A missing tool can turn a mining objective into a wood, stick or crafting-table task. A stored item can replace a gathering trip.
4. The executor checks results, records failures and stops dependent steps if a prerequisite fails. Unreachable sites cool down. When many targets fail from one spot, Alex slows its retries.
5. The next decision considers actual inventory and observed blocks again. Unfinished construction uses the saved blueprint. Unexpected occupied cells are marked obstructed.

`!alex why` describes the current project and either the pending step or the most recent result. `!alex stats` shows completed and failed actions. Successful waits and actions interrupted for safety are tracked separately. A milestone means Alex met a condition at least once. Equipment and inventory listings describe what it has now.

`!alex needs` lists current gaps. Use `!alex needs 2` for the next page. In the field journal, **Goals** shows the last observed progress against pack reserves, worn protection, home projects and a recovery kit. The counts come from the selected profile. These are recurring targets, so consuming supplies or losing equipment can lower the score. Counts in accessible chests with recorded contents are listed separately from the pack. An older save gets this report when Alex next observes that dimension.

Alex prefers stronger armor and replaces a plain worn piece at 10% durability or lower when it has a healthy spare. It can craft replacements for iron armor and shields. It leaves enchanted gear, elytra and other off-hand items in place. The number beside a tool in `!alex gear` is its remaining durability.

At 12 health or below, a fed Alex can stop work and wait for natural regeneration if no immediate threat is present. It resumes at 18 health or after 15 seconds without improvement. Low oxygen or lava takes priority even during an escape. When burning, it can enter nearby shallow water with a solid floor. If a mob approaches while Alex is inside an intact shelter, it can shut its own gate and wait for the danger to pass.

On the surface in the Overworld, Alex starts returning at sunset (tick 12000), about 50 seconds before tick 13000 at normal server speed. It also seeks cover in daytime thunderstorms and resumes outdoor work in ordinary rain. If a shelter is unfinished, it heads toward home and tries to add light. The home point by itself offers no protection.

With `autonomy.sleepWhenAlone` enabled (the default), Alex can furnish a completed shelter and sleep through the night. It needs a player list showing only itself in the Overworld. Alex uses a bed it placed after checking both halves, the gate, walls, roof, lighting and nearby threats. The server controls night skipping and the respawn point. When it lacks a bed, Alex can make shears, collect matching wool from nearby adult sheep without visible names and craft a bed. Disable this option to leave sheep and beds alone, especially on shared servers where the player list may be filtered.

When food is scarce, Alex looks for ripe crops, melons, hay, stored food and ingredients it can cook. A nearby pond, a hoe and seeds let it start a garden with up to six new plots. It searches for sunlit soil within four blocks of water, clears grass, tills, replants and can turn bones into bone meal to speed growth. After eight unsuccessful patches of grass it pauses the seed search for 90 seconds. Crops still need time to grow.

### Default and Cave Dweller

The default policy establishes a surface camp and explores three rings of eight sectors, up to 36 blocks from home. Sectors become eligible for another visit after ten minutes. The planner tries to return toward base beyond 55 blocks. A resource trip can extend beyond a survey ring. Completion of a project does not guarantee every other prerequisite is available.

If stone is buried, Alex can open a starter quarry away from the camp. It cuts a stair through at most eight layers, then follows a two-block-high horizontal seam. The route is capped at 40 steps. Alex saves the current face between trips, protects the floor and adds lights when available. It can burn planks to turn logs into charcoal where coal is hard to find.

Gardens favor sunlit soil beside water. When food is scarce or a wheat or bread order is active, Alex can instead plant up to four dry plots beside camp. Crops on dry farmland grow more slowly. Alex can use bone meal to speed growth. At critical hunger with enough crops growing nearby for a meal, it can pause for up to two minutes before resuming the search. Crop growth and seed drops depend on the server.

If it has stone tools but still needs iron after surveying eight sectors, Alex can start a prospecting mine. It requires a chest, furnace, spare inventory space, daylight, health, food and torches. The staircase turns every eight steps, descends up to 44 levels and never targets below Y 16. Its floor is reserved and the mine route appears in the journal. Obstructions can end an expedition early. Use `!alex builds` to see the entrance, step count and light count.

The default profile can mount a diamond expedition in the Overworld after surveying at least 16 sectors. This requires a gated shelter, workshop, stocked recovery kit, good health, protection on all four armor slots, a usable shield or totem, two picks including an iron or better one, food, torches and room for drops. Set `autonomy.deepMining` to `false` to disable these trips.

Alex extends an existing iron staircase when possible. The target is Y −52, limited to a 128-level descent with at least 12 levels left above the world floor. A 16-step gallery ends the search. Alex returns along recorded steps in short legs when provisions run low, when it has three diamonds, or when it reaches the limit or an unsafe cut. It can resume after resupplying. A blocked or exhausted mine stays closed. There is no guarantee of finding ore or of an unobstructed route home.

On the journal's **Overview** tab, **Route profile** appears below the map after the first recorded step. Choose a mine, quarry or branch, then click the elevation chart or move the slider with the arrow keys. The map highlights the selected step and shows its coordinates. Amber squares mark recorded torches. The chart follows the walking route, so steps above one another are still individually selectable. This is a record of past travel. Other players or terrain changes may have altered the route.

Cave Dweller packs wood, attempts a staircase toward `undergroundBaseDepthTarget` and records `surface_entry_main` and `home_core`. On the stairs it dug, Alex can excavate a three-by-three room, keep the center aisle open and install a crafting table, chest, furnace and torch. It can light two ten-block branches and mark each endpoint after reaching it. A blocked route can be deferred while the other one is finished. A protected or unsafe block in the workshop pauses excavation. Inspect the site and use `!alex why` to see what happened.

The depth target is a Y coordinate. A descent is capped at 44 levels and leaves at least 12 blocks above the bottom of the dimension. This heuristic can misclassify exposed low terrain or a high cave. Cave Dweller avoids surface errands at night and limits surface visits using `maxSurfaceMinutesPerTrip`. The home command prefers this profile's underground core or surface entry in the current dimension.

Use `!alex persona list`, `!alex persona stage`, `!alex persona lock` and `!alex persona unlock` to inspect or restrict hot swapping. The selected persona and lock are remembered per world. The template retains some legacy personality weights for compatibility. Current decision rules use the depth, surface trip limit and supply thresholds.

### Requests and control

- `!alex stock <item> <count>` switches to automatic play and sets a single local supply target for this dimension. It replaces any previous request. Use `!alex stock list` for names and `!alex stock cancel` to clear it. Counts include the pack and last observed chest contents. On completion the target is recorded once. Subsequent projects may consume those items.
- `!alex auto off` disables the local project selector. It does not activate a model. `!alex auto on` enables the selector while preserving the current mode. `!alex mode auto` enables local projects and switches back from manual mode.
- `!alex pause` or `!alex stop` interrupts movement and suspends the normal loop, including automatic escape while idle. Owner actions and `!alex tick` are still possible. `!alex resume` restarts normal decisions. Pausing in dangerous terrain can be fatal.
- `!alex safety off` disables the independent survival reactions. Leave it on during unattended sessions. Individual actions still check their own prerequisites and safety limits.
- `!alex wp list`, `!alex wp info <name>` and `!alex wp del <name>` manage points. Waypoint names are normalized to 24 characters. A point cannot be followed across dimensions.
- Controls use the configured Minecraft username. Keep `privateReplies` enabled to avoid broadcasting coordinates. Chat plugins can change the message format. If the server blocks whispers, use a trusted world before enabling public replies.
- If Alex exhausts its reconnect attempts, restart it once the server is available. The project selector recovers from its save and the new inventory. Pause, safety toggles and model instructions last for the current process, including automatic reconnects.

## World memory

Alex derives `data/worlds/<id>.json` from its username and either `worldId` or the server host and port. Use a distinct ID for each LAN save. Reusing an ID on a different world can send Alex to unrelated coordinates. Run one writing bot per world record.

Each dimension tracks its own structures, stations, single chests, resources, crops, tree plots, recent death, milestones, retry state and last 30 projects. Inventory and the death counter are shared across dimensions. Alex removes resource markers when the loaded block has changed and keeps markers in unloaded chunks.

After respawn, Alex checks the pack and equipped items against its last pre-death inventory. Matching counts skip the trip, including when a server keeps inventory. If items are missing, Alex can make up to two approaches within four minutes and 64 blocks. It needs daylight, health, food, pack space and a clear site. It avoids threats, lava and unsafe landings. Any item entity with a matching name can be a candidate. Names and counts cannot prove ownership, enchantments or durability.

`!alex recovery` and **Activity → Last death** show the earlier counts and pickups confirmed during deliberate recovery actions. Incidental pickups on the walk back, replacement items or gear retained on respawn can restore the inventory without appearing as deliberate pickups. Check `!alex inv`, `!alex eq` and `!alex log` for current supplies and recent changes.

Alex writes a temporary file and renames it into place. When only the game clock and the time spent waiting have changed, it saves at most once every 15 seconds. Inventory changes, new decisions, position, health and explicit saves still take effect immediately.

The shelter starts with 47 planned positions for walls, roof and lighting. A site can also have up to eight one-block dips above firm ground. Alex fills these first, starts the roof from a low side wall and checks the floor again when inspecting the shelter. New shallow holes become repairs. Liquids, deeper drops and unstable support disqualify the floor. The gate and optional bed are recorded separately.

Use `!alex log` for recent changes, `!alex log iron` to filter by item and `!alex log iron 2` for the next page. In the journal, select any item under **Supplies** to jump to its history. **Activity** can filter by item, action or equipment slot. The 80 most recent entries per dimension show net changes to the pack and worn gear. Equipping a shield moves it to the off-hand without counting it as a loss. Repeated actions with identical changes are grouped if they occur less than two minutes apart.

An entry records what changed while Alex was doing that action. Nearby pickups or gifts can coincide with an action. External changes between actions appear as inventory updates. Counts on chest transfers are from the pack's perspective, so a deposit shows a negative amount. Opening the chest updates its separate contents record.

Chest counts reflect the last visit. Alex checks for space in existing stacks and can expand to four separate chests under inventory pressure. If another chest joins one of them, Alex clears that entry's contents and avoids the pair until it observes a single chest again. Ownership is inferred from confirmed placement at a coordinate. A replacement of the same block type in exactly the same spot may be indistinguishable.

Updates use a temporary file followed by a rename. Back up the entire `data/worlds` directory before moving machines. A corrupt file is left in place, and startup reports the path. Close Alex, save a copy elsewhere and restore a valid backup or move the file aside to start fresh. The first new record imports a legacy `data/waypoints.json` once if present. Verify old coordinates before running near an existing base.

Static journals are local snapshots. Their **Open memory** button reads a file in the browser. The optional live reader listens only on a random port on `127.0.0.1`, has no commands and serves the selected world's snapshot. Stop it with Ctrl+C. Pausing the viewer stops refreshes. The project header shows whether the bot itself was paused when the snapshot was saved. A saved time that stops advancing can mean Alex is paused, disconnected or has no new observations. Do not share the page or JSON if the coordinates are private.

## Optional model planning

Automatic projects and supply requests need no API key. Use `!alex goal <task>` for a free-form instruction when a provider is configured, or select `!alex mode manual` to use `initialGoal`. Model planning uses a restricted action vocabulary. A model can still make poor decisions and can change terrain or send public text in game.

Configure the desired providers under `llm.providerOrder`. The template supports OpenRouter, Gemini and OpenAI with compatible chat-completion endpoints. Set `OPENROUTER_API_KEY`, `GEMINI_API_KEY` or `OPENAI_API_KEY` in the process environment or replace the matching placeholder in your ignored local config. A generic `LLM_API_KEY` is used only with a single configured provider. No dotenv loader is required or included. Use only endpoints you trust with the key and observation.

Manual requests send the task, bot and nearby player names and positions, known waypoints, nearby terrain and creatures, inventory, some stored supplies, project state and recent results. Public chat is excluded unless `llm.includeChat` is true. Whispers are excluded from chat history. Commands that set a free-form goal intentionally send the goal text. Keep private information out of goals.

A failed request or unusable plan can fall through to the next provider. The default `maxRequestsPerHour` is 60 total attempts per running process, including retries. The default `minIntervalMs` is 10000 between automatic planning ticks. Forced ticks still count toward the budget. The limit resets on process restart and is not a spending cap. Set `llm.enabled` to false to disable all model calls.

## Common issues

| Symptom | Check |
| --- | --- |
| Missing config or owner error | Run setup, edit the local file and choose different owner and bot names. |
| Cannot join | Verify the port after opening LAN, login mode, allowlist and matching game version. |
| No reply | Confirm the owner name and whisper support. Check the console for a spawn message. |
| No project activity | Inspect `!alex status` and `!alex why`. Try `!alex resume` and `!alex mode auto`. Night, hostile mobs and blocked paths can delay work. |
| No suitable site | A lit shelter needs solid ground and usable approaches near home. Alex can clear ordinary grass but leaves crops and unexpected blocks in place. |
| Tree remains cut | Replanting needs a matching sapling, suitable soil and open space away from builds. Alex tracks up to 16 simple oak, spruce, birch, jungle, acacia or cherry plots. Giant trees, blocked trunks and delayed drops can leave gaps. |
| Stale supplies | Check the chest's last observation in the journal. Make sure its lid is clear and it is a single chest. |
| Frequent travel failures | Inspect the route in game. Alex deliberately avoids unsupported drops, parkour, unsafe digging and automatic scaffolding. |
| Model cooldown | Check `!alex stats`, provider settings and the request budget. Local mode works independently. |
