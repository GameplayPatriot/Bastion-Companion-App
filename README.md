# Bastion

A desktop companion app for Star Citizen, built in Rust with [Tauri 2](https://tauri.app). Bastion keeps track of where you are, what you earn, how you died and what you can craft, while you play.

It only **reads**: the game's own telemetry stream, `Game.log` and your keybindings file. It never touches game memory, injects anything or sends anything to the game. The one file it writes is `user.cfg`, to add the telemetry line, and only when you ask it to.

![Bastion's dashboard](docs/screenshots/dashboard.png)

*Pictures in this README come from the demo version, with made-up data.*

> **Bastion is unofficial and independent. It is neither endorsed nor supported by Roberts Space Industries or Cloud Imperium Games.** It is a free, fan-made tool for Star Citizen, with no ads, paid features or paywalls. Star Citizen is a trademark of Cloud Imperium Games.

## Your data and privacy

Read this before installing.

- **What stays on your PC:** everything Bastion reads from the game (its telemetry, `Game.log` and keybindings) and everything it works out from them (your history, transactions, inventory, settings). The game's telemetry never leaves your PC.
- **Social Tools (optional, off until you sign in):** if you sign in with Discord, Bastion's server keeps your profile (name, picture, RSI handle if you verify it), your org membership, trade posts and messages, and calendar events. Status sharing is off until you turn it on; when on, your org sees whether you're in game and the place from your `Game.log`. Nothing from the telemetry is shared. Your aUEC is never shared.
- **Anonymous check-ins:** while it runs, Bastion tells its server every few hours that an install is in use (counted once a day), with a random install ID, Bastion's version, the game channel (LIVE or PTU) and the Windows version. Nothing that identifies you. Turn it off in Settings › Help & diagnostics.
- **Refinery order sharing (optional, off until you turn it on):** in Industrial › Refinery Timers you can share the refinery orders you log, to make everyone's refinery calculator more exact. Only the numbers you type in from the terminal (refinery, method, material, amounts, cost, time, bonus) and the date are shared, never your name, handle, org, location or anything from the telemetry. It needs Social Tools sign-in so you can remove everything you shared at any time.
- **Bug reports:** only sent when you choose to. They include your recent `Game.log`, Bastion's own log and any screenshots you add (sent as they are), with your UEX token, telemetry passphrase and personal details removed. They go to Bastion's server (kept 90 days) and to the developer's private Discord channel, where only the developer can read them.
- **Deleting your data:** Social Tools › Sharing settings › **Delete account** removes everything Bastion's server keeps about you, at once. Uninstalling and deleting `%APPDATA%\com.patriotindustries.bastion\` removes everything on your PC.
- **Limits:** Bastion only knows what the game writes to `Game.log` and sends through its telemetry. Some things the game doesn't share (for example who killed you on foot since patch 4.4, or where a hauling contract's cargo is picked up), and the newer telemetry fields only come from game versions that send them.
- **Support and privacy contact:** open an issue on this repository, or use **Report a bug** in the app.

Bastion reads the game's telemetry with CIG's official telemetry schema from the [Star Citizen SDK](https://github.com/cig-oss/starcitizen-sdk), used under the Star Citizen Developer Terms and Licence. See [Licences and credits](#licences-and-credits).

## How to install

**Bastion runs on Windows 10 and 11.**

1. Download **[Bastion-Setup.exe](../../releases/latest/download/Bastion-Setup.exe)** from the [latest release](../../releases/latest).
2. Run it. If Windows SmartScreen says "Windows protected your PC", choose **More info**, then **Run anyway**. Windows does this for new apps that don't have a paid signing certificate.
3. Click through the installer. It installs for your Windows user only (no admin rights needed) and adds Bastion to the Start menu.
4. Bastion opens with a short tour. It finds your Star Citizen folder by itself and can turn on the game's telemetry for you (then fully restart the RSI Launcher and the game).
5. On game versions that ask for one, copy the **Game Telemetry Passphrase** from the game (Options › Comms, FOIP, VR & Head Tracking) into Settings › Setup › Telemetry passphrase. It only goes to the game on your PC.

**Updating:** Bastion updates itself. It checks for new versions, downloads them in the background and installs when you choose **Restart to update** or when you close it, never mid-game. Settings › Updates shows your version and what's new.

**Uninstalling:** Windows Settings › Apps › Installed apps › Bastion › Uninstall. Your data stays in `%APPDATA%\com.patriotindustries.bastion\` until you delete that folder.

## What it does

**Pilot**
- **Dashboard**: where you are (system › planet › city, jurisdiction, Armistice), your wallet with a graph for the session, your ship and vitals, this session's play time and aUEC per hour, recent transactions, deaths and your equipped gear (with where your helmet is).
- **Transactions**: every change in your aUEC balance with where you were and what you were flying. Filter by this game session, 24 hours, 7 days or all; add notes; export to CSV.
- **Kill Feed**: your deaths (on foot and in ships), revives, ships you lost and ships you destroyed or disabled. Since patch 4.4 the game doesn't log who killed whom, so player and NPC kills can't be counted.
- **Inventory**: every place you keep things, what's in each, and every place an item is in.
- **Hangar**: your ships, plus ones you've flown recently that you can add with one click.
- **Contracts**: every contract you've taken this game session with its objectives ticked off as you go. Add one to the Route Planner in one click.
- **Session** and **Route Planner**: time on each activity and performance; the order of stops for your hauling missions.

**Database**
- **Ships**, **Shop** (weapons, armor, clothing, gear), **Blueprints** (what you own, what you can craft now, which contracts give the ones you want), **Cargo Grids** (every ship's grids in 3D), **Keybinds** (find any key and where it is in the game's menus) and **Wikelo** (every Wikelo contract, what he wants and how much you already have).

**Industrial**
- **Mining Codex**: every mineable material, its best sell price, what you hold, what's refining, the Wikelo goals that need it and the blueprints that use it.
- **Commodities**: where to buy and sell, and what a whole hold sells for.
- **Refinery Calculator**: compares every refining method for a load.
- **Refinery Timers**: log the real order from the terminal and Bastion times it, tells you when it's ready and learns from it.

**Social Tools** (optional, sign in with Discord)
- **Profiles** with RSI handle verification, **friends**, your **org** (crew, fleet, stats), a **trade board** with private chats, and a **calendar** of game and org events. Everything you share starts off and is up to you (Sharing settings), and you can delete your account there.

**Also**
- **In-game overlay**: pop-ups over the game (blueprints, ships lost, aUEC, Armistice, contracts, CrimeStat, shields and hull, refinery jobs ready, AFK and helmet reminders), a quantum travel countdown and a session bar with an optional clock.
- **AFK warning** before the game's idle kick, and a **helmet reminder** when you head out without it on.
- **Sounds** for the moments that matter, with your own sound files if you like, and quiet interface sounds (both can be turned off).
- **Alt accounts**: each RSI account keeps its own history.
- **Ring dock**: a slim bar of ring gauges on the edge of your screen over the game (quantum, contract, refinery, fuel), with Bastion's search and alerts. Click a ring to open that section.
- **Touch screen**: your own cockpit of action keys, info tiles and MFD screens on a second display, a tablet or a touch monitor.
- **Themes**: eleven of them, and the app icon follows the theme.
- **Updates itself** from GitHub releases.

## Where the data comes from

| Feature | Source |
|---|---|
| aUEC, current ship, vitals | The game's local gRPC telemetry (`127.0.0.1:2942`) |
| CrimeStat, what you're doing, shields, hull, quantum travel, tracked contract, performance | The telemetry, on game versions that send it (5.0 and later) |
| Contracts and objectives | `Game.log` contract notices, and the tracked contract from the telemetry |
| Location, jurisdiction, Armistice, your handle | `Game.log` |
| Deaths, revives, ships lost and destroyed | `Game.log` (see "Deaths and ships") |
| Transactions | Telemetry balance changes, labelled with the item when Game.log has a matching shop line |
| Inventory | `Game.log` inventory moves (store, move, equip) and shop buys/sells; items can be added by hand |
| Equipped gear, where your helmet is | `Game.log` (`AttachmentReceived` lines) |
| AFK warning | Windows' idle time and which program is in front (never which key) |
| Wikelo contracts | [Star Citizen Wiki](https://starcitizen.tools) |
| Shared refinery orders | Players who chose to share (terminal numbers only), through Bastion's server |
| Your keybindings | The game's `actionmaps.xml` and exported layouts (read-only) |
| Default keybinds | Names and keys typed from the game's own Options › Keybindings screen (January 2027); driving keys from the [Star Citizen Wiki, Guide:Controls](https://starcitizen.tools/Guide:Controls) (CC BY-SA 4.0), bundled |
| Item names, pictures, blueprints, cargo grid sizes | [Star Citizen Wiki API](https://api.star-citizen.wiki) |
| Prices, shops, ships for sale | [UEX Corp API](https://uexcorp.space/api) |
| Owned pledge ships | Entered by you (RSI has no hangar API) |

CIG documents the telemetry in its [developer docs](https://developers.robertsspaceindustries.com/sc/sdk/5.0.0/telemetry/) and publishes the schema in the [Star Citizen SDK](https://github.com/cig-oss/starcitizen-sdk); Bastion has that schema built in. It may still change between game releases. The **Telemetry inspector** in Settings shows the raw stream. Bastion only reads the telemetry: it never uses Game Telemetry Actions, and nothing from the telemetry leaves your PC.

## First run

The first time Bastion opens, a short tour checks your setup (game folder, handle, telemetry), lets you pick a theme and start-up screen, and shows you around. To set up telemetry by hand:

1. **Settings › Setup**: check the game folder (the `LIVE` folder by default).
2. **Turn telemetry on**. This sets the `GRPC_CLIENT_SERVER_ENABLED=true` Windows user variable and adds `server.game.telemetry.enabled = 1` to `user.cfg`. If `user.cfg` is under Program Files and the app can't write to it, add that line yourself.
3. On game versions that ask for one, paste the game's **Game Telemetry Passphrase** into **Telemetry passphrase** (each install, LIVE or PTU, keeps its own). Keep the game's **Local Services Access** on **Local Only**.
4. Fully quit the RSI Launcher, including its tray icon, then start it and the game. The two dots in the bottom-left of the app turn green.

## Supporting Bastion

Bastion is free and always will be: no ads, no paid features. If you'd like to help with its costs, you can leave a tip on Ko-fi: [ko-fi.com/gameplaypatriot_](https://ko-fi.com/gameplaypatriot_).

Tips go to GameplayPatriot, who makes Bastion. They're voluntary and get you nothing extra: no early access, no priority support, no special features. Roberts Space Industries and Cloud Imperium Games neither collect nor endorse donations.

In the app, the same link is in Settings › Updates › Support Bastion, in the title bar's cup and at the bottom of the sidebar. The cup and the sidebar link hide while streamer mode is on, and Settings › Updates can turn them off.

## Updates

Bastion updates itself from this repo's releases (`tauri-plugin-updater`, `src-tauri/src/releases.rs`): it checks 25 seconds after start, every 15 minutes after that, when you open the Dashboard (at most every 5 minutes) and straight away when you switch between Stable and Beta, against `https://github.com/GameplayPatriot/Bastion-Companion-App/releases/latest/download/latest.json` (Beta: the `beta-channel` release's `latest.json`), downloads by itself if allowed, and installs on **Restart to update** or when Bastion closes. Updates are signed: the public key is in `src-tauri/updater-pubkey.txt` and the private key is a GitHub secret; an update that doesn't match the key isn't installed.

How to publish a release is in [RELEASING.md](RELEASING.md). In short: push a `v*` tag and `.github/workflows/release.yml` builds and signs Setup.exe, publishes it with `latest.json` to this repo's Releases, and publishes `site/` (the download page) to GitHub Pages for stable versions. The **Build installer** workflow checks every change to main on Windows and keeps an unsigned installer on the run's page.

**Start with Windows** (Settings › Window & touch screen) adds Bastion to your user's startup list (HKCU Run key, no admin rights needed) and starts it in the tray.

## Running from source (Windows)

Requirements: [Rust](https://rustup.rs) (with the Visual Studio C++ build tools it offers to install), and WebView2, which is already on Windows 10 and 11.

Double-click these in the project folder:

| Script | What it does |
|---|---|
| `run.bat` | Test run of the app (keep the black window open while using it) |
| `build-installer.bat` | Builds the installer and shows it in Explorer. Double-click it to install |
| `update.bat` | Takes the newest `bastion*.zip` from Downloads, copies the new code in, builds, installs silently and reopens the app |

After a successful update, `update.bat` deletes `target\debug` (test builds from `run.bat`, often several GB) and older `bastion*.zip` files next to the zip it used. `target\release` is kept so the next update builds quickly.

Commands, if you prefer a terminal:
```powershell
cargo run -p pi-companion            # run the app
cargo test --workspace               # run the tests
cd src-tauri; cargo tauri build      # build the installer (needs: cargo install tauri-cli --version "^2" --locked)
```

To work on the UI without the game, open `ui/index.html` in a browser. It runs on demo data (`ui/mock.js`).

Logs: the app's activity log (last 7 days) is in `%APPDATA%\com.patriotindustries.bastion\logs\`. Settings › Help & diagnostics › **Export diagnostics** zips the logs with your settings (UEX token removed) and the end of Game.log, for bug reports.

## Project layout

```
core/            Rust library: all the logic, no UI (testable on its own)
  schema/           CIG's official telemetry schema (cig-sdk/, with its licence) and its compiled form
  src/schema.rs     loads the built-in telemetry schema
  src/telemetry.rs  gRPC client (dynamic messages via prost-reflect + tonic)
  src/gamelog.rs    Game.log tailer and line parser
  src/engine.rs     ties it together, stores data as JSON in the app data folder
  src/ledger.rs     aUEC transactions
  src/stash.rs      inventory (what's stored where)
  src/blueprints.rs blueprint library, owned/wanted, imports
  src/cargo.rs      cargo grid layouts
  src/keybinds.rs   reads the game's keybindings files
  src/playtime.rs   sessions and play time
  src/channels.rs   LIVE, PTU and other installs
  src/uex.rs        UEX Corp API client with caching
  data/             built-in data (item names, cargo layouts, default keybinds, what's new)
  tests/            end-to-end tests (fake game exe + fake gRPC server, real Game.log samples)
src-tauri/       Tauri app: windows, tray, overlay, updater, app icon, commands the UI calls
ui/              HTML/CSS/JS interface (no build step)
site/            the download page (published to GitHub Pages)
```

App data (settings, transactions, deaths, inventory, fleet) is stored in `%APPDATA%\com.patriotindustries.bastion\`.

## Layout and search

![The Industrial tab's pages](docs/screenshots/navigation.png)

The sections (Pilot, Database, Industrial, My org, Everyone, Calendar) sit along the bottom of the window. Click one and its pages pop up above it, each with an icon and a line on what it's for; pick a page and the pop-up closes, or click anywhere else or press Esc. Settings is the last tab. Settings › Navigation offers a side rail, a folding sidebar or one big menu instead, a list or grid for the pop-up, and hover animations for the tabs. The bar along the very bottom shows Telemetry and Game.log status, your ship, Armistice and place, refinery jobs and your handle.

The window has no Windows title bar: the top bar takes its place. Drag the window by any empty part of it, double-click to maximise, and use the buttons at the top right to minimise, maximise or close. Edge snapping and Win + arrow keys still work.

**Ctrl K** (or the search box) searches everything: pages, commodities, refinable materials, ships and items. Arrow keys move, Enter opens, Esc closes.

## Settings

![Settings](docs/screenshots/settings.png)

Settings is one page you can scroll. The index on the left is grouped (Look & feel, In the game, Data & accounts, Help) and follows you as you scroll; click a section to jump to it. Each section's header says how many settings it has and how many you've changed, and the filters at the top show everything, only what you've changed, or what still needs you. Changes save as you make them; there's no Save button. The box at the top left finds any setting by name.

## First-run tour

New installs (`welcome_done` false) get a short tour (`startTour` in `ui/app.js`): a welcome, a setup check with a button to turn telemetry on, theme and start-up screen, then spotlights on the Dashboard, the page tabs, search, the Blueprint library and the touch screen and overlay, and a last step with shortcuts to try. Esc skips, the arrow keys move; spotlights whose part of the app isn't there are skipped. Replay it from Settings › Help & diagnostics › **Replay the tour**. In the browser demo, add `?welcome`.

## Dashboard

Pilot › Dashboard: a Now column with location (and badges), wallet with a balance graph for the session, ship (with its SCU from UEX) and vitals, then quick links (Commodities, Refinery, Cargo Grids opened on your ship, Blueprints with any received this session), combat over the last 24 hours, this session (time played, places visited, aUEC per hour), recent transactions, the kill feed and equipped gear. The session comes from Game.log (`state.session`: `started_at`, `places`, `blueprints`) and resets with each new game session.

## Transactions

Pilot › Transactions lists every aUEC change. **This session** means your game session (from when Star Citizen started, per Game.log), so restarting Bastion doesn't hide what you earned; with the game closed it shows your last session. When a range is empty but older transactions are saved, the page says so and offers **Show all**. Transactions and the Kill Feed have a LIVE/PTU switch.

## Deaths and ships

![Kill Feed](docs/screenshots/kill-feed.png)

Since 4.4 Game.log has no kill lines, so Bastion works deaths out from other lines (`core/src/gamelog.rs`, `DeathTrack` in `core/src/engine.rs`):

- **On foot**: the notice `Standby, Local Emergency Services Are En Route` means you're downed. If `[CSessionManager::OnClientSpawned] Spawned!` follows within 10 minutes, it was a death; otherwise you were revived. The notice that repeats right after a respawn or an eject is ignored. (Needs the game in English.)
- **In a ship**: `<[ActorState] Dead> … ejected from zone … destroyed vehicle` is a death in that ship.
- **Ships**: `<Vehicle Destroyed>` lines are ships you lost (you're the owner or driver) and ships you destroyed or disabled (you're the killer), with the reason.
- Your player ID comes from the `<Player Inventory Request Complete>` line. Older builds' `ScheduleRespawn … OnPlayerDeath` lines are read too.
- Telemetry also reports deaths; a death from the log within 30 s corrects a guessed telemetry one instead of adding a second. Guessed ones can be marked "Was a death" or "Was a backspace".
- **Scan old logs** (Kill Feed) reads every saved log in `logbackups` for past deaths.

## Inventory

![Inventory](docs/screenshots/inventory.png)

Pilot › Inventory: places down the left (All items with a total, what's on you including what you're wearing, each station with how many of its items Bastion has seen out of the number the game gives, and Lost on death) and one table on the right.

- All items: every item once, with every place it's in (chips you can click to open that place) and a total.
- A station: Here (count there) and Also at (where else), the seen/known bar, Set as home and Add by hand.
- Filter by type (Weapons, Armor, Tools & medical, Ammo, Consumables, Other; `item_type` in `core/src/stash.rs`), sort by name, type, count or when it last moved, and search.
- The game logs moves, not lists, so stashes fill in as you store, move, buy or equip things. When you die, what was in your backpack and armor moves to Lost on death until you click Got it back / Gone. A new patch asks whether your stashes were wiped.

## Commodities, Ships and Shop

![Commodities](docs/screenshots/commodities.png)

Industrial › Commodities shows where to buy and sell each commodity. Its **Sale estimate** view (`cargoEstimate` in `ui/app.js`) takes what's in your hold (commodity + SCU, several lines) and shows the best place to sell each, and the best single stop for all of it (terminals ranked by how many of your commodities they buy, then total), optionally within one system. It warns when a load is bigger than the terminal's reported demand (`scu_sell`). Prices are UEX community reports and change through the day.

Database › Ships (page id `dbships`) and Database › Shop (page id `shop`, with an Items / Armor switch) share one page; each keeps its own open tabs, and the old page id `database` opens Shop. Ships lists every ship with its Wiki picture, filters for Wikelo rewards and your hangar, and manufacturers; each ship opens in a tab with prices, rentals and Wikelo contracts. Shop lists items by category (UEX Corp categories; armor under Armor). Paint and colour editions are grouped under one tile per base item, and the item's tab has an Edition toggle. Click an item to open it in its own tab, with its picture, description, the key stats for its type (DPS, rate of fire, range and magazine for weapons; damage reduction, weight class, temperature range and slot for armor), fire modes and attachment slots, and where to buy or sell it. Your fleet is Pilot › Hangar; its Details button opens the ship in Database › Ships.

- A few seconds after start, the app downloads the Wiki's weapon and armor list in the background, so the Database doesn't look items up one by one. It refreshes when the game version changes or after a week.
- Lists use small copies of the Wiki pictures; the full picture loads only in an item's tab. Saved pictures are served straight from disk (`piimg://`).

### Wikelo ships

Ship lookup marks ships you can earn from Wikelo (badge and a "Wikelo" filter) and lists the contract and reward. The list is built in (`core/data/wikelo_ships.json`), taken from the Star Citizen Wiki's Wikelo page in December 2026. Wikelo's contracts change between patches, so update that file when they do.

## Wikelo

![Wikelo](docs/screenshots/wikelo.png)

Database › Wikelo lists every Wikelo contract (from the Star Citizen Wiki) with what he wants for it, how much of each item is already in your inventory and where it is. Mark rewards as goals to get one shopping list for all of them; Bastion tells you (with a sound, if you like) when everything for a goal is in your inventory, and when you pick up an item a goal needs.

## Blueprints

![Blueprints](docs/screenshots/blueprints.png)

Database › Blueprints is laid out like the in-game Item Fabricator. Data comes from the Star Citizen Wiki API (credit: api.star-citizen.wiki):

- `GET /api/blueprints` is downloaded in the background 20 seconds after start, then again after a week or a game update, and saved to `blueprints.json`. The page's Refresh button downloads it again.
- `GET /api/blueprints/{uuid}` is fetched when a blueprint is opened and kept for a week: requirement groups with quality modifiers, and unlocking missions with their chances.
- Owned blueprints: your own switch wins; then blueprints Game.log says you received (`Received Blueprint: <name>` notifications, in any language once the phrase is learnt); then default blueprints. Names that don't match a blueprint are listed under History › Couldn't match, where you can point them at the right one.
- Old logs: on first start (and from Blueprints › Scan old logs) Bastion reads Game.log and every `.log` in `logbackups`.

Library: category tabs (Armor, Clothing, Weapons, Tools, Ammo, Ship components, Food & medical, Cargo, Misc, Mining) with a progress bar each; cards with the crafted item's Wiki picture; Everything / Owned / Missing / Wanted / Can craft now filters; armor and clothing grouped into sets. **All** with **Everything** shows Wanted and Can craft now, then every blueprint; long lists show 120 at a time with **Show more**. Ammo is decided first, from the type or the name (`BP_AMMO`: magazine, ammo, battery, cartridge, rounds, "(40 Cap)"), so magazines aren't filed under Weapons. Selecting a card opens a side panel with materials against your stored inventory, the set, and the contracts that can give it; Full details opens the fabricator view with the quality sliders.

- **Wanted**: star the ones you're after; the overview adds up the contracts across your wanted blueprints and lists the ones that give the most.
- **Import**: paste names or open a .txt/.csv/.json export. Bastion shows what it'll add, what it's unsure of (with suggestions), what you already own and what it can't find; nothing changes until Add, and each import can be undone from History.
- **Catching up**: when your saved logs start later than you started playing, a notice offers Import a list or Quick mark (click cards to mark them owned).
- **Unlock alerts** say whether the blueprint was on your wanted list and whether it completes a set.

Stats come from the blueprint's slots (the Wiki's `aspects`); each slot's material quality moves the stat modifiers, applied to the crafted item's base stat (`GET /api/items/{output_item_uuid}`). Dismantle: Items I own matches your stored items to blueprints; Material search lists what items give back; "Worth" uses UEX average sell prices.

## Industrial

### Mining Codex

![Mining Codex](docs/screenshots/mining-codex.png)

Industrial › Mining Codex lists every mineable material (ship, ROC and hand mining), with a search and filters. Pick one for what it's mined with, its best sell price raw and refined (UEX), how much you hold and where, any refinery job that has it, the Wikelo goals that need it and every blueprint that uses it, with whether you own it, want it or can craft it now.

### Refinery calculator

![Refinery calculator](docs/screenshots/refinery.png)


**All Refinery figures are rough estimates.** The refinery terminal's own numbers are the ones that count.

Industrial › Refinery Calculator: pick a refinery and enter each material and amount (as the terminal lists them). Bastion compares all nine methods: refining time, fee, yield and SCU out, tagging the most SCU, the fastest and the best per hour among high-yield methods.

- Yield: every commodity keeps the same share for each method: 45% (High yield methods), 38.25% (Moderate) or 31.5% (Low). The station's bonus for the commodity (UEX `refineries_yields`) multiplies it. Materials whose saved quotes keep a different share get a factor learned from those quotes.
- Each method has a fixed time multiplier (XCR 0.5, Cormack 1, Gaskin 2, Kazen 3, Electrostarolysis 4, Pyrometric 8, Thermonatic 12, Ferron 16, Dinyx 48), and the fee grows with the amount by cost tier.
- **Save a real quote** (`refinery_quotes.json`) sets the time and fee scale; quotes at the chosen refinery are preferred, since workload changes time and fee. Each number says where it comes from.
- "Best refineries for this load" ranks refineries by the extra SCU their bonuses give your materials.
- Orders other players chose to share count too, after odd ones are left out, and the page says how many it used.

### Refinery timers

![Refinery timers](docs/screenshots/refinery-timers.png)

Industrial › Refinery Timers: copy the order from the refinery terminal when you confirm it (refinery, method, each material's QTY and YIELD in cSCU, cost and the terminal's processing time). Bastion times it with the terminal's own time, shows it with time left, and tells you when it's ready, in the app and on the overlay. Each material is saved as a quote, so the calculator gets more exact. Sharing your orders anonymously to help everyone's calculator is off until you turn it on (see [Your data and privacy](#your-data-and-privacy)).

## Cargo Grids

![Cargo Grids](docs/screenshots/cargo-grids.png)

Database › Cargo Grids shows each ship's cargo grids in 3D (CSS 3D, one cube per SCU; drag or use Turn/Tilt; scroll to zoom). Dragging never selects the numbers on the boxes. Each grid has a tag with its letter and SCU that always faces you; the **Grid SCU** button turns the tags off (remembered in `bastion.cgTags`). The list on the right shows each grid's size, its SCU and what fits in it.

Ships come from UEX's vehicle list (those with SCU); grid sizes come from the Star Citizen Wiki (`cargo_grids` in metres, turned into 1.25 m cells, and `cargo_limits.max_scu_box`), kept a week in `cargo_ships.json`. Box fitting uses the container sizes 1, 2, 4, 8, 16, 24 and 32 SCU, up to the ship's largest box; boxes keep their height and only turn on the floor. "Max boxes" caps any size (`cgPack` in `ui/app.js`): sizes are packed biggest first, each up to its cap, and the space left goes to the next size down.

A ship shows its built-in layout if it has one (`core/data/cargo_layouts.json`, 90 ships, mapped by hand, with each grid placed where it sits in the ship); otherwise its Wiki grids side by side (`cgFromWiki`), since the Wiki doesn't say where each grid sits.

## Keybinds

![Keybinds](docs/screenshots/keybinds.png)

![Keybinds map](docs/screenshots/keybinds-map.png)

Database › Keybinds (page id `keybinds`) lists Star Citizen's keys with the ones you've changed.

- **Your changes** come from the game's own files, read-only: `user/client/0/Profiles/default/actionmaps.xml` (what you changed in Options › Keybindings) and any layouts exported to `user/client/0/controls/mappings/`, for the install being followed (`core/src/keybinds.rs`). Inputs like `kb1_lalt+n`, `js2_button4`, `js1_rotz` or `js1_hat1_up` become "Left Alt + N", "Button 4", "Twist", "Hat 1 ↑"; devices come with their Windows names and, when the name says so, which hand. Common action ids get friendly names (`KNOWN` in keybinds.rs); a change whose name matches a default replaces that default and shows what the default was.
- **Default keys** (keyboard and mouse only) are bundled in `core/data/keybind_defaults.json`, taken from the Star Citizen Wiki's [Guide:Controls](https://starcitizen.tools/Guide:Controls) (CC BY-SA 4.0, as edited 13 July 2026). The game keeps its real defaults in its packed files, which Bastion doesn't open, so a patch can change keys before this list is updated. There are no joystick or gamepad defaults: for those, Bastion lists what you've set.
- **List**: search what you want to do (similar words match too: "land" finds landing gear and docking; whole words only), filter by mode and device, and pick a row for its key, tap/hold, default, where it came from, and anything else on the same key in that mode.
- **Find it in the game**: each bind says where it is in Options › Keybindings › Advanced Controls Customization (the section, e.g. "Flight - Quantum Travel"), and gives its name (with a Copy button) and one key word for the game's keybindings search. Sections come from `menu_section` in keybinds.rs for your own binds and the `menu` field in keybind_defaults.json for defaults; `menu_sure` is true where patch notes or the Wiki name that section, and the app says "probably" otherwise, since CIG renames sections now and then.
- **Map**: the keyboard (with nav keys, numpad and mouse) coloured by what each key does in the chosen mode, with a red dot on keys you changed; click a key for everything on it. For Joystick, a grid per stick of its buttons, hats and axes, free ones in grey.

## Ring dock

Settings › Window & touch screen › Ring dock, Alt+Shift+P (changeable), or the tray menu. It's its own window (`ui/dock.html`, drawn by `ui/dock.js`): transparent, always on top, no taskbar button, and never focused, so the game keeps your keys. The window is only as big as the bar (and the section that's open), so the rest of the screen still goes to the game. It only shows over the game in Borderless Windowed.

The rings are gauges: quantum (countdown and % of the jump, from telemetry), contract (steps done), refinery (your tracked jobs from Refinery Timers) and hydrogen while you're seated. A ring with nothing to show folds away unless **Keep empty rings** is on; Search, Alerts and Settings always stay. Alerts are worked out from what Bastion already knows: refinery jobs ready, low hydrogen or quantum fuel, a contract about to end, CrimeStat, and your helmet. With **Open by itself**, Quantum opens when a jump starts and Alerts when a new one comes in, and they fold back after 10 seconds (not while the mouse is over the dock).

The **media ring** (`src-tauri/src/media.rs`) shows what's playing while the dock is open: song, artist, album, cover and position from Windows' media controls (GlobalSystemMediaTransportControlsSessionManager), sent to the dock as `dock-media` once a second when something changed (the cover only when the song changes). Its player sends play/pause, next and previous the same way (`media_control`). **Media ring** in the dock settings picks Spotify and the YouTube Music apps (default), any player, or off. It never touches the player or the game. Windows only.

Search is the same as Ctrl K in the app (commodities and prices, ships, items) plus what you own and your keybindings. Clicking the box makes the dock focusable for the moment; Esc, picking a result or clicking back into the game hands the keys back, and the result opens in the main window.

Edge (left, right, top, bottom), place along the edge (start, middle, end), display, see-through bar, how solid, numbers under the rings, keep empty rings, open by itself, keep on top and open at start are in Settings, and the first few in the dock's own Settings ring. The page tells the app its size and where the bar sits inside it (`dock_layout`), and `windows::dock_place` keeps the bar in the same spot when a section opens.

## RS scanning

Bastion says what a radar signature (RS) is: one rock's value times the number of rocks, so 17,080 is Iron (4,270) × 4. `core/src/rs.rs` matches a number against the signature values Bastion knows, which come from the Star Citizen Wiki API (`/api/locations/{slug}?include=resources`): a starting place plus where you are now and the places above it, each looked up at most once a week and kept in `rs_signatures.json` in the app's data folder (never shipped with the app, credited wherever they show).

The **scan window** (Settings › Mining › RS scanning) is a frame over the HUD's signature readout, set once per screen size with **Pick the area…** (`ui/rspick.html`): Bastion takes a still of the chosen display, you drag the frame over the number, and it shows what it reads before you save. While your seat is in Scanning and the ship is in NAV or SCM (both from telemetry), `src-tauri/src/rsscan.rs` copies just that rectangle twice a second (GDI) and reads the digits with Windows' built-in text recognition (Windows.Media.Ocr). The same number twice in a row is a scan. Nothing else on screen is read, the game's process is never touched, and nothing is sent anywhere. If nothing could be read for 45 seconds of scanning, Bastion says so once. Windows only.

A scan (read, or typed in the Mining codex's **RS calculator** or the ring dock's Scan ring) goes to `Engine::rs_scan`, which keeps it in the **Scan log** (`rs_scans.json`, last 500) and sends an `rs_scan` event: the overlay shows a card (its own pop-up type, `rs_scan`), the ring dock a Scan ring, and the touch screen MFDs a SCAN page, each as chosen in Settings › Mining.

## In-game overlay

Settings › In-game overlay (off by default). It's a second window (`ui/overlay.html`): transparent, always on top, no taskbar button, never focused, and it ignores the mouse, so clicks go to the game. It covers the main screen and only shows while StarCitizen.exe is the window in front. Ctrl+Shift+O (changeable) or the tray menu hides and shows it. It only works with the game in Borderless Windowed. It reads nothing from the game itself: pop-ups come from the same events as the app (blueprint unlocks, transactions, deaths and ships, Armistice and quantum arrivals, refinery jobs, play time).

Each kind of pop-up uses the default style (card, compact pill or banner), its own style, or is off. Cards and pills stack in a corner (newest first, three at most); banners show at the top or bottom centre. The session bar (play time, aUEC, location, Armistice) can sit in any corner or centred at the top or bottom. Test a card / pill / banner sends a sample.

## AFK warning and helmet reminder

Settings › AFK & helmet. The **AFK warning** (off until you turn it on) warns you on the overlay, or with a Windows notification when you're alt-tabbed, after 10 and 15 minutes without a key or mouse press in the game; both times are yours to set. Bastion only learns which program is in front and how long since your last input, never which key, and it never presses anything for you.

The **helmet reminder** goes off when you leave a station or city, or your ship is delivered, and your helmet is on your hip or you have none on. It comes from `Game.log`, which notes a helmet going onto your head or the hook at your hip; it doesn't note one going into your backpack, so "no helmet" is only known after you load in or respawn without one.

## Sounds

Settings › Sounds: short chimes for an AFK warning, a Wikelo goal ready, picking up an item a goal needs, friend and trade messages, a wanted blueprint dropping and the helmet reminder. Each has its own switch and Play button, and can use your own MP3, WAV, OGG or M4A file (kept on your PC, never uploaded). Pick a volume and a style (Holo, Terminal or Soft). Interface sounds (quiet ticks for pages, buttons, switches and sliders) are off until you turn them on.

## LIVE, PTU and other installs

`core/src/channels.rs` finds the installs (LIVE, PTU, EPTU, TECH-PREVIEW, HOTFIX) next to the game folder setting and in the default RSI location. Settings `channel_mode` is `auto` (follow the one being played; it switches when another starts writing its log) or a channel to stick to. Pick it from the version pill in the status bar or Settings › Setup.

Each install keeps its own history: LIVE's in the data folder, the others in `channels/<CHANNEL>/` (transactions, deaths, inventory, play time; each install also has its own telemetry passphrase). Blueprints received only count on LIVE; "Turn telemetry on" writes user.cfg for every install. In the browser demo, add `?channel=PTU`.

## Sessions and play time

A session is one Game.log. It's live ("Playing now") only while `StarCitizen.exe` is running (checked every 20 s). When the game stops or a new Game.log starts, the session is saved to `playtime.json`. At start-up (and on "Read the game logs again") `core/src/playtime.rs` reads the start and end of Game.log and every `logbackups\*.log` for their first and last timestamps, giving the total, last 7/30 days, average, longest and the last 100 sessions. You can add a rough estimate of time before your oldest saved log; it's added to the total (shown with "~") but not to the other stats.

## Start-up screen, themes and app icon

The main window starts hidden; a small start-up screen (`ui/splash.html`) plays in the chosen style (`shield`, `boot`, `checklist`, `preflight` or `off`) until the app is ready. It isn't shown when Bastion starts with Windows.

Settings › Appearance › Theme switches between Bastion (default), Terminal, Teal Terminal, Industrial, MFD, Holo Glass, WatchTower, Midnight Violet, Crimson Night, Deep Space and Synthwave (`set_theme`). In `ui/styles.css` the default palette is `:root`; each theme is an `html[data-theme="…"]` block that swaps the variables. New colours should use the variables, not hex, so they follow the theme.

The **app icon** follows the theme (`src-tauri/src/icon.rs`, setting `icon_follows_theme`, on by default; Settings › Appearance › App icon). The themed icons in `src-tauri/icons/themes/` are the standard icon recoloured to each theme's background and accent. Windows, the overlay, the start-up screen and the tray change at once. On Windows, Bastion's desktop and Start menu shortcuts (any `.lnk` whose target is Bastion's exe) get their icon pointed at a copy of the theme's `.ico` in the app data folder, or back at the exe for the red default. Bastion.exe's own icon is built in and stays red.

## Item names and pictures

Gear names are picked from, in order: your own renames → the built-in list in `core/data/item_names.json` → the Star Citizen Wiki API (cached) → a tidied internal name. To ship better names to everyone: Settings › Names & data › **Export my renames**, then merge the entries into `core/data/item_names.json`.

Item and ship pictures come from the Star Citizen Wiki API. Each is downloaded the first time it's shown and kept in the `images` folder in the app data folder; Settings shows how much space they take and has a Clear button. The pictures belong to Cloud Imperium Games, shown for free fan use with credit to the Star Citizen Wiki.

## Taskbar and app ID

The installer gives Bastion's shortcuts the app ID `com.patriotindustries.bastion` (the bundle identifier), and Bastion claims the same ID when it starts (`APP_USER_MODEL_ID` in `src-tauri/src/lib.rs`), so it groups with your pinned button however it was started. A test fails the build if that ID and the `identifier` in tauri.conf.json ever differ.

## Logo and font

The logo is a red outline shield with the BASTION wordmark, in Barlow Semi Condensed Bold, bundled in `ui/fonts/` under the SIL Open Font License (`ui/fonts/OFL-Barlow.txt`). App icons are in `src-tauri/icons/`; the installer images are `src-tauri/installer/sidebar.bmp` and `header.bmp`.

## Licences and credits

- **Star Citizen telemetry schema:** `core/schema/cig-sdk/api.proto` and `types.proto` are unmodified copies from the official [Star Citizen SDK](https://github.com/cig-oss/starcitizen-sdk) (release sc-5.0.5, for game 5.0.0), used under the **Star Citizen Developer Terms and Licence** ([`core/schema/cig-sdk/LICENSE`](core/schema/cig-sdk/LICENSE)), with CIG's [`NOTICE`](core/schema/cig-sdk/NOTICE). Changes: none to the files; `core/schema/official.protoset` is the same schema compiled, and it's built into the app. The licence and notice are also in the app (Settings › Updates › About Bastion) and in `ui/legal/`.
- **How Bastion follows those terms:** it is free with no ads or paid features; it only reads the telemetry, never sends game actions and never automates gameplay; it keeps the telemetry on your PC (nothing from it is shared with other players or sent to Bastion's server); it explains what it does and how it uses data before you install (above, and on the download page); and it says plainly that it's unofficial. It uses its own name and logo, not CIG's.
- **Trademarks:** Star Citizen®, Squadron 42, Roberts Space Industries and Cloud Imperium are trademarks of Cloud Imperium Games. Bastion is compatible with Star Citizen and uses those names only to say so.
- **Star Citizen Wiki:** item data, names and pictures from the [Star Citizen Wiki API](https://api.star-citizen.wiki), credited here and in the app; commercial use isn't allowed. Default keybinds from the Wiki's [Guide:Controls](https://starcitizen.tools/Guide:Controls) are CC BY-SA 4.0. Item and ship pictures belong to Cloud Imperium Games.
- **UEX Corp:** prices, shops and ships for sale from the [UEX Corp API](https://uexcorp.space/api).
- **Fonts:** Barlow Semi Condensed, SIL Open Font License (`ui/fonts/OFL-Barlow.txt`).

**Bastion is unofficial and independent. It is neither endorsed nor supported by Roberts Space Industries or Cloud Imperium Games.**

## Notes

- Release builds use `lto = "thin"` and `codegen-units = 16` (root `Cargo.toml`) so updates compile faster. For a fully optimized public build, set `lto = true` and `codegen-units = 1`.
- Market data is crowd-sourced by UEX Corp and can be out of date.
