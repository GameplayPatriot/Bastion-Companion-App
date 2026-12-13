# Bastion

A desktop companion app for Star Citizen, built in Rust with [Tauri 2](https://tauri.app).

- **Live location**: your location hierarchy (system › planet › city › spot), jurisdiction, armistice status and quantum destination.
- **Wallet and transactions**: your live aUEC balance. Every balance change is logged with where you were and what you were flying. You can add notes and export to CSV.
- **Kill feed**: who you killed and who killed you, with weapon and zone, K/D, top weapon and nemesis.
- **Commodities lookup** (Lookup › Commodities, page id `market`): where to buy and sell any commodity, from UEX Corp data.
- **Ships**: your fleet, plus ships you've flown recently that you can add with one click. Ship lookup shows where to buy or rent a ship in-game and the price.
- **Org (preview)**: Comms, Org Map and Trade Board mock-ups. They save locally only, and no server is connected yet.

It only reads the game's own telemetry stream and `Game.log`. It never touches game memory or game files, apart from adding the telemetry line to `user.cfg` when you ask it to.

## Where the data comes from

| Feature | Source |
|---|---|
| aUEC, current ship, vitals, death events | The game's local gRPC telemetry (`127.0.0.1:2942`), live in 4.10.3+ |
| Location, jurisdiction, armistice | `Game.log` (LIVE telemetry has no location yet; the app switches to telemetry automatically if it starts sending one) |
| Kill feed | `Game.log` `<Actor Death>` lines when the game writes them (4.10.x doesn't); otherwise telemetry deaths, with backspaces guessed from health |
| Your handle | `Game.log` |
| Transactions | Telemetry balance changes, labelled with the item when Game.log has a matching shop/commodity line |
| Prices, shops, ships for sale | [UEX Corp API](https://uexcorp.space/api) |
| Owned pledge ships | Entered by you (RSI has no hangar API) |
| Inventory (what's stored where) | `Game.log` inventory moves (Store / Move / equip) and shop buys/sells, deduplicated across restarts; worn containers' contents are recorded as "Lost on death" when telemetry reports a death; items can also be added by hand |
| Equipped gear | `Game.log` (`AttachmentReceived` lines), named via the [Star Citizen Wiki API](https://api.star-citizen.wiki) |

CIG hasn't documented the telemetry API, and it may change with any patch. The **Telemetry inspector** in Settings shows the raw stream so you can see what changed.

## First run

1. Open **Settings** and check the game folder (the `LIVE` folder by default).
2. Click **1 · Enable telemetry in the game**. This sets the `GRPC_CLIENT_SERVER_ENABLED=true` Windows user variable and adds `server.game.telemetry.enabled = 1` to `user.cfg`. If `user.cfg` is under Program Files and the app can't write to it, add that line yourself.
3. Click **2 · Set up telemetry**. This reads the telemetry format out of `StarCitizen.exe` and saves it as a `.protoset`, since the game doesn't publish its schema. Run it again after big patches.
4. Fully quit the RSI Launcher, including its tray icon, then start it and the game. The two dots in the bottom-left of the app turn green.

## Running from source (Windows)

Requirements: [Rust](https://rustup.rs) (with the Visual Studio C++ build tools it offers to install), and WebView2, which is already on Windows 10 and 11.

Double-click these in the project folder:

| Script | What it does |
|---|---|
| `run.bat` | Test run of the app (keep the black window open while using it) |
| `build-installer.bat` | Builds the installer and shows it in Explorer. Double-click it to install |
| `update.bat` | Takes the newest `bastion*.zip` from Downloads, copies the new code in, builds, installs silently and reopens the app |

**Updating:** download the new zip to your Downloads folder. The app notices it (on start, when you switch back to it, and every 10 minutes) and shows **"Version X is ready to install"** with an **Update now** button. That closes the app and runs `update.bat` for you. You can also run `update.bat` yourself. Your data is kept, and the version number shows in Settings.

Build logs and the app's own activity log (last 7 days) are saved in `%APPDATA%\com.patriotindustries.bastion\logs\`. Settings → **Export diagnostics** zips them up with your settings (UEX token removed) and the end of Game.log, for troubleshooting.

After a successful update, `update.bat` deletes `target\debug` (test builds from `run.bat`, often several GB) and older `bastion*.zip` files next to the zip it used. `target\release` is kept so the next update builds quickly.

Commands, if you prefer a terminal:
```powershell
cargo run -p pi-companion            # run the app
cargo test -p pi-core                # run the tests
cd src-tauri; cargo tauri build      # build the installer (needs: cargo install tauri-cli --version "^2" --locked)
```

If you push this to GitHub, `.github/workflows/build-windows.yml` builds the installer there too. Run it from the Actions tab, or push a tag like `v0.1.1`.

To work on the UI without the game, open `ui/index.html` in a browser. It runs on demo data.

## Project layout

```
core/            Rust library: all the logic, no UI (testable on its own)
  src/schema.rs     finds the telemetry schema embedded in StarCitizen.exe
  src/telemetry.rs  gRPC client (dynamic messages via prost-reflect + tonic)
  src/gamelog.rs    Game.log tailer and kill/login parser
  src/ledger.rs     aUEC transaction log
  src/uex.rs        UEX Corp API client with caching
  src/engine.rs     ties it together, stores data as JSON in the app data folder
  tests/e2e.rs      fake game exe + fake gRPC server → full pipeline test
src-tauri/       Tauri app: window + commands the UI calls
ui/              HTML/CSS/JS interface (no build step)
```

App data (settings, transactions, kills, fleet, schema) is stored in `%APPDATA%\com.patriotindustries.bastion\`.

## Next: org server

The org pages are built against local data only. To make them real, add a shared backend (for example Supabase with realtime, or a small Rust server). It needs to handle sign-in, chat channels, location sharing that members opt into, and trade listings. Then replace the `store.get/set` calls in `ui/app.js` with calls to that backend.

## Item names

Gear names are picked from, in order: your own renames → the built-in list in `core/data/item_names.json` → the Star Citizen Wiki API (cached in the app data folder) → a tidied internal name.

To ship better names to everyone: in Settings → Item names, click **Export my renames**, then merge the entries from `patriot-item-names.json` into `core/data/item_names.json` (internal name → display name) and release a new version.

## Pictures

Item and ship pictures come from the Star Citizen Wiki API too. The app saves each picture's address with the item's cached name, downloads the picture the first time it's shown, and keeps it in the `images` folder inside the app data folder. Only the wiki's own picture hosts are used. Settings › Logs & diagnostics shows how much space they take and has a Clear button.

The Equipped gear card shows the selected piece's picture in the middle: your core armor by default, then your undersuit if the core has no picture, then a body outline. Click any piece to show its picture; double-click a name to rename it. With no picture, a body outline is shown.

The pictures belong to Cloud Imperium Games. Shown for free fan use with credit to the Star Citizen Wiki; take them out if the app is ever sold.

## Database

Lookup › Database has a Ships / Items / Armor switch. Ships lists every ship with its Wiki picture, filters for Wikelo rewards and your hangar, and manufacturers; each ship opens in a tab with prices, rentals and Wikelo contracts. Items and Armor list items by category (UEX Corp categories; armor categories under Armor). Paint and color editions are grouped under one tile per base item (by name: "P4-AR Rifle Blacklist" goes under "P4-AR Rifle"), and the item's tab has an Edition toggle. Each row has the item's Star Citizen Wiki picture; pictures load a few at a time as you scroll. Click an item to open it in its own tab, with its picture, description, the key stats for its type (DPS, rate of fire, range and magazine for weapons; damage reduction, weight class, temperature range and slot for armor), fire modes and attachment slots, other details, and where to buy or sell it. Tabs stay open while you use other pages. Lookup › Commodities (formerly Market) covers commodities only. Your fleet is Pilot › Hangar; its Details button opens the ship in Database.

### Speed

- A few seconds after start, the app downloads the wiki's weapon and armor list in pages of 100 (stats and picture addresses) in the background, so the Database doesn't look items up one by one. It refreshes when the game version changes or after a week; Settings › Logs & diagnostics shows its status.
- Lists use small copies of the wiki pictures (160 px; 320 px for ships); the full picture loads only in an item's tab.
- Saved pictures are served to the window straight from disk (`piimg://`), not as text.

## Wikelo ships

Ship lookup marks ships you can earn from Wikelo (badge and a "Wikelo" filter) and lists the contract and reward. The list is built in (`core/data/wikelo_ships.json`), taken from the Star Citizen Wiki's Wikelo page in December 2026. Wikelo's contracts change between patches, so update that file when they do.

## Updating from the app

Settings › Updates (or the banner) › **Update now** runs `update.ps1 -Status <file>` with no console window. The app stays open and shows an updater window with each step, the build progress and the log ("Show details"); **Run in background** hides it. When the build is done the script marks the status "installing", the app closes itself, the installer runs silently and the new version opens with a "What's new" note (`core/data/whats_new.json`). If something fails, the window shows why, with Copy log / Open log folder / Try again. Running `update.bat` by hand still uses the console view.

The installer uses the images in `src-tauri/installer/` (sidebar 164×314, header 150×57, 24-bit BMP).

**Start with Windows** (Settings › Window & pop-out) adds the app to your user's startup list (HKCU Run key, no admin) and starts it in the tray.

## Layout and search

Pilot, Lookup and Org are tabs across the top; the pages of the open tab are listed under it, and each tab remembers its last page. Settings and the pop-out window are the icons at the top right. The bar along the bottom shows Telemetry and Game.log status, your ship, armistice and place, refinery jobs (click to open the Refinery) and your handle and org.

The window has no Windows title bar: the top bar takes its place. Drag the window by any empty part of it (the logo and the space between the tabs and search), double-click to maximise, and use the buttons at the top right to minimise, maximise or close. Close follows the X-button setting. Resizing from the edges, the window shadow, edge snapping and Win + arrow keys still work; the Windows 11 snap-layout menu on hovering maximise doesn't appear with custom buttons.

The status bar also shows your game version as a small pill with a LIVE or PTU tag. Type it in Settings › Game ("Game version", for example `4.10.3 LIVE`) and the pill shows exactly that; leave it empty to use the version read from Game.log (patch from the branch line, and the install folder for LIVE or PTU). Clicking the pill opens Settings.

**Ctrl K** (or the search box) searches everything: pages, commodities (opens Commodities on it), refinable materials (opens the Refinery with it filled in), ships (opens the ship in the Database) and items. Items come from the saved Wiki catalog (`search_items`), so they appear once the catalog has downloaded; prices for an item opened this way show if UEX has a game id for it. Arrow keys move, Enter opens, Esc closes.

## One app, with an admin mode

Since 0.2.23 there's one app for everyone, **Bastion** (`com.patriotindustries.bastion`, `%LOCALAPPDATA%\Bastion\bastion.exe`). Before that there were two builds, Bastion Admin and a public Bastion.

- **Admin mode** (layout builder, Social Tools preview, the in-app updater) is offered only when the game itself says the org admin is logged in: the Game.log login or telemetry handle matches `ADMIN_HANDLE` in `core/src/cargo.rs`. A handle typed in Settings doesn't count. Once seen it's remembered (`admin_seen` in the data folder) and dropped as soon as anyone else logs in on that PC. `Engine::admin_allowed` decides; `is_admin` = allowed and Settings `admin_mode`. The UI gets `edition` ("admin"/"public"), `admin_allowed`, `admin_mode` and `admin_ask` in the state.
- Game.log is a plain file, so this hides the switch, it doesn't lock anything. That's fine while every admin tool only changes things on that PC. Once sign-in exists, the account should decide who's an admin.
- **Switching**: the tag by the logo (Admin / Public view), or Settings › Admin mode (`set_admin_mode`). Both only appear for the admin.
- **At start-up**, when the admin is remembered and Settings `admin_ask` is on, the start-up screen asks "Open Bastion as: Admin / Public view" (`BastionSplash.ask`). The main window waits for the answer (`startup_question`, then `choose_mode`, which calls `windows::answered`). After two minutes with no answer it opens with the last choice. With the start-up screen off, the main window asks instead. Started with Windows, it keeps the last choice. "Always use this" turns `admin_ask` off; Settings turns it back on.
- **Moving from Bastion Admin**: the first time Bastion starts, `windows::merge_admin_data` copies `%APPDATA%\com.patriotindustries.companion` into Bastion's data folder. It does this before anything opens files there, and writes the `merged_admin_data` flag. Any data from the old public test install is moved to `com.patriotindustries.bastion-public-test`. Bastion Admin's data folder is left as a backup. `remove_admin_install` then uninstalls Bastion Admin and moves Start with Windows across.
- The update to 0.2.23 runs Bastion Admin's old update script, which reopens Bastion Admin afterwards. Open **Bastion** from the Start menu once and the rest happens on its own.
- Demo: `?edition=public` (public view), `?visitor` (someone else: no switch), `?ask` (start-up question; add `&splash=off` to see it in the main window).


## LIVE, PTU and other installs

`core/src/channels.rs` finds the installs (LIVE, PTU, EPTU, TECH-PREVIEW, HOTFIX) next to the game folder setting and in the default RSI location; one counts as installed when it has a Game.log or `Bin64\StarCitizen.exe`. The install being played is the one whose Game.log was written in the last 90 seconds.

Settings `channel_mode` is `auto` (follow the one being played; a watcher checks every 5 s and switches when another starts writing its log) or a channel to stick to. Pick it from the version pill in the status bar or Settings › Star Citizen versions (`set_channel_mode`). A custom Game.log path in Settings still wins.

Each install keeps its own history: LIVE's in the data folder as before, the others in `channels/<CHANNEL>/` (`ledger.json`, `kills.json`, `stash.json`, and its own telemetry schema if set up there, else LIVE's). Switching saves one, loads the other, clears live state (location, session, gear) and rereads that install's Game.log. Transactions and Kill Feed show LIVE by default with a LIVE/PTU switch (`get_transactions` / `get_kills` take an optional `channel`). Blueprints received only count on LIVE; "Enable telemetry" writes user.cfg for every install. In the browser demo, add `?channel=PTU`.

## Start-up screen and first-start welcome

The main window starts hidden (`"visible": false`). At start-up `windows::start_up` opens a small `splash` window (`ui/splash.html`, 640 x 400) in the chosen style, unless the style is `off` or Bastion was started with Windows (`--minimized`, stays in the tray). The main UI calls `app_ready` after its first render: the splash closes (after at least 2.5 s, so it doesn't flash) and the main window shows. A 12 s failsafe shows the main window if the UI never reports ready.

Styles (`ui/splash-styles.js`, shared by the splash window, the welcome and Settings): `shield`, `boot`, `checklist`, `preflight`, or `off`. They draw from the theme variables, so every theme recolours them, and show real progress polled from `get_state` (settings, Game.log, where you are, telemetry, opening Bastion). Settings › Start-up screen picks one (`set_splash`) and Preview plays it (`preview_splash`, closes itself).

The first time Bastion starts (`welcome_done` false in settings) a welcome asks for a theme and a start-up screen, then `finish_welcome`; What's new waits until it's closed. In the browser demo add `?welcome` to see it.

## Themes

Settings › Theme switches between Bastion (default), Terminal, Teal Terminal, Industrial and MFD. The choice is saved in settings (`theme`, set with the `set_theme` command, which emits `theme_changed` so the pop-out switches too) and cached in localStorage (`bastion.theme`) so each window paints in it from the first frame. In `ui/styles.css` the default palette is `:root`; each theme is an `html[data-theme="…"]` block that swaps the variables (`--bg`, `--panel`, `--line*`, `--text*`, `--accent-main` for highlights, `--red` for danger, …) plus a few touches: scanlines (terminals), a left bar on summary cards (Teal), solid amber title bars and segmented gauges (Industrial), cut corners and cyan title tabs (MFD). New colours should use the variables, not hex, so they follow the theme.

## Social Tools (preview)

The Org section is now Social Tools (section id `org`; pages `crew`, `trade`, `ops`, `socialsettings`). It's a preview with test data (`socSeed()` in `ui/app.js`, kept in `S.social` until Bastion closes; Settings › Reset test data starts over). Nothing is sent anywhere. Your own row uses your real location and ship when Bastion has them.

- Crew: members (in game, Bastion open, offline), a map of Stanton's planets and Pyro with members pinned where they share their location, and who sees yours (Org, Officers, No one). Message on Discord / Copy handle for /invite.
- Trade Board: WTS/WTB listings with filters and search, a price check against UEX for commodities, posting (optionally to Discord), and Mark sold / Remove on your own.
- Ops: upcoming ops with roles, ship requirements and slots; sign up, switch roles or leave; create an op from a type preset; how it appears in Discord.
- Settings: location and ship sharing, Discord status preview, and (admins) the Discord server, channels for ops, listings and shares, and Discord roles mapped to Bastion permissions.

Chat stays on Discord. The planned live version signs in with Discord (server membership and roles decide access), verifies RSI handles, and stores ops and listings in a hosted backend (Supabase) that posts to Discord channels; see the canvas for the design.

## Dashboard

Pilot › Dashboard (design C on the canvas): a Now column with location (and badges), wallet with a balance graph for the session (from transactions since the session started), ship (with its SCU from UEX) and vitals, then quick links (Commodities, Refinery, Cargo Grids opened on your ship, Blueprints with any received this session), combat over the last 24 hours (12 two-hour bars), this session (time played, places visited, aUEC per hour), recent transactions, the kill feed and equipped gear. The session comes from Game.log (`state.session`: `started_at`, `places`, `blueprints`), reset on each new game session.

## Cargo Grids

Lookup › Cargo Grids shows each ship's cargo grids in 3D (CSS 3D, one cube per SCU; drag or use Turn/Tilt). Ships come from UEX's vehicle list (those with SCU); grid sizes come from the Star Citizen Wiki (`/api/vehicles`, `cargo_grids` in metres, turned into 1.25 m cells, and `cargo_limits.max_scu_box`), kept a week in `cargo_ships.json`. Box fitting uses the container sizes 1 (1×1×1), 2 (2×1×1), 4 (2×2×1), 8 (2×2×2), 16 (2×4×2), 24 (2×6×2) and 32 (2×8×2) SCU, up to the ship's largest box; boxes keep their height and only turn on the floor. "Max boxes" caps any size per ship (`cgPack` in `ui/app.js`): sizes are packed biggest first, each up to its cap, on the floor or on other boxes, and the space left goes to the next size down. With no caps set it shows the chosen size alone.

A ship shows its hand-built layout if it has one; otherwise its Wiki grids side by side (`cgFromWiki`); otherwise nothing until it's mapped. The builder starts from whichever of those the ship has, so Wiki grids only need moving into place, and ships the Wiki lists no grids for (like the C2) are built from scratch. Layouts are format version 2; older box-based layouts are dropped on load.

- Built in: `core/data/cargo_layouts.json` (90 ships as of 0.2.13, mapped by GameplayPatriot; drafts identical to a built-in layout are cleared on load; format `{"format": "bastion-cargo-layouts", "version": 2, "layouts": {"carrack": {"v": 2, "ship": "Carrack", "grids": [{"name": "Rear left", "cells": [[x, y, z], ...]}], "max_box": 16}}}`), shipped with every copy. Packing keeps boxes inside each grid's cells, on its floor or on other boxes.
- The grid builder is admin only: it shows when the handle the game reports (Game.log login or telemetry, not the Settings override) is `GameplayPatriot` (`ADMIN_HANDLE` in `core/src/cargo.rs`). Click the build floor or a cell's face to place cells (brush W × L × H, 1 × 1 × 1 by default); right-click, Shift-click or Erase removes them; Ctrl Z undoes. Grids are separate groups of cells (New grid; click a grid to place into it), can be named, moved (arrows, Page Up/Down) and turned (R). Saved drafts go to `cargo_layouts_local.json` and only the admin sees them. Export all writes every layout to `bastion-cargo-layouts-<date>.json` on the Desktop; that file replaces `core/data/cargo_layouts.json` to build them in for everyone.
- The lock lives on each user's PC, so it isn't unbreakable, but only layouts built into a release reach other users.

## Blueprints

Lookup › Blueprints is laid out like the in-game Item Fabricator. Data comes from the Star Citizen Wiki API (credit: api.star-citizen.wiki):

- `GET /api/blueprints` (paged, 100 a page) is downloaded in the background 20 seconds after start, then again after a week or a game update, and saved to `blueprints.json` (only the fields the page uses: name, type, grade, craft time, default flag, ingredients, dismantle returns and dismantle time/efficiency). Settings aren't needed; the page's Refresh button downloads it again.
- `GET /api/blueprints/{uuid}` is fetched when a blueprint is opened and kept for a week in `blueprint_details.json`: requirement groups with `min_quality` and quality `modifiers` (linear `value_segments`), and unlocking missions with their chances.
- Owned blueprints: your own switch (`blueprints_owned.json`) wins; then blueprints Game.log says you received; then default blueprints. Received ones come from the game's notification line `<SHUDEvent_OnNotification> Added notification "Received Blueprint: Spectre: "` (the later Update/Remove lines for the same notification are ignored). They're saved in `blueprints_received.json` and matched to the Wiki list by name: an exact match, else the only blueprint whose name starts with it. Names that don't match are listed under the library.
- Old logs: on first start (and from Blueprints › Scan old logs) Bastion reads Game.log and every `.log` in `logbackups` next to it. It only reaches as far back as those backups go.

Stats come from the blueprint's slots (the Wiki's `aspects`: Frame, Emitter, Aperture Iris and so on). Each slot takes one material, starts at its `initial_quality` (500) on a `slider_min`–`slider_max` slider, and carries the stat `modifiers` (for example Integrity ×0.9 at quality 0 to ×1.1 at 1000). The materials themselves have no modifiers. Without aspects, Bastion uses the modifiers on `requirement_groups`. The actual value is the crafted item's base stat (from `GET /api/items/{output_item_uuid}`, kept a week in `blueprint_items.json`, for example `durability.health` for Integrity and `vehicle_weapon.damage_per_shot` for Impact Force) times the quality effect; stats without a known base show a dash.

Craft: the library filters by five icon groups (Armor; Weapons; Ammo; Ship components: power plants, shields, coolers, quantum drives and ship weapons; Misc: everything else) plus Owned only. Each material has its own quality slider (from its minimum quality to 1000, plus Set all). Stats multiply each material's modifier at its quality; the bar shows where that sits between the worst and best possible. "Have" checks your stored inventory by name.

Dismantle: Items I own matches your stored items to blueprints by class or name. Material search lists every material items give back, then the items that return it, then the item. "Worth" uses UEX average commodity sell prices.

## Refinery

**All Refinery figures are rough estimates.** The page says so at the top: yield, time and cost are worked out from standard method yields, UEX's station bonuses and your saved quotes, and the refinery terminal's own numbers are the ones that count.

Lookup › Refinery: pick a refinery and enter each material and amount (as the terminal lists them). Bastion compares all nine methods: refining time, fee, yield and SCU out, tagging the most SCU, the fastest and the best per hour among high-yield methods.

- Station bonus per material: UEX `refineries_yields`.
- How the terminal works (from a nine-method sweep at Levski, 8 SCU of Construction Pieces):
  - Yield depends on the method's yield tier. High keeps the most, Moderate 3 points less, Low 6 points less (20 / 17 / 14% for that salvage).
  - The fee depends on the cost tier (Low 63 : Moderate 127 : High 383 per 8 SCU there) and grows straight with the amount.
  - Each method has a fixed time multiplier: XCR 0.5, Cormack 1, Gaskin 2, Kazen 3, Electrostarolysis 4, Pyrometric 8, Thermonatic 12, Ferron 16, Dinyx 48.
  - The terminal's tier labels are used; UEX's method ratings are out of date.
- Yield: every commodity keeps the same share for each method: 45% (High yield methods), 38.25% (Moderate) or 31.5% (Low), with no station bonus. The station's bonus for the commodity (UEX `refineries_yields`, same as UEX's CSV export) multiplies it: Corundum at HUR-L2 (+1%) keeps 45% × 1.01 = 45.45%. Quality doesn't change it. A material whose saved quotes keep a different share gets a factor learned from those quotes (Construction Pieces keep 41% of the standard share at Levski, Construction Material Salvage 33%).
- Salvage with no quotes of its own uses the middle factor of your salvage quotes. Levski's Construction Salvage +8% and Construction Rubble +9% are built in (`KNOWN_BONUSES` in `ui/app.js`) for when UEX's table doesn't list them.
- A quote saved without a refinery is treated as having no station bonus, and the page says so.
- Time and fee growth with the amount is learned only from quotes at the same refinery (workload differs between refineries); the scale comes from quotes at the chosen refinery, else the middle of all refineries.
- Saved quotes (Refinery › Save a real quote, `refinery_quotes.json`) also set the time and fee scale. Quotes at the chosen refinery are preferred, because workload changes time and fee. Your stream quote and the Levski sweep are added once as starting quotes. The stream quote (Levski) has no bonus recorded, so Bastion looks it up in UEX's table by refinery and material name.
- UEX's public work-order reports (`refineries_audits`, very few, older game versions) aren't used.
- Each number says where it comes from: your quote, from your quotes (that material), or base yield + this refinery's bonus.
- "Best refineries for this load" ranks refineries by the extra SCU their bonuses give your materials, with UEX's workload reading (`refineries_capacities`; UEX doesn't say what it measures).
- These are estimates; the terminal's quote is the final word.
- "I started this job · track it" saves the job (`refinery_jobs.json`); the page shows time left, and Bastion pops up a notice when it's ready.

## Taskbar and app ID

The installer gives Bastion's shortcuts the app ID `com.patriotindustries.bastion` (the bundle identifier; `com.patriotindustries.companion` until 0.2.22, so pins of Bastion Admin need re-pinning once). Bastion claims the same ID when it starts (`SetCurrentProcessExplicitAppUserModelID`, `APP_USER_MODEL_ID` in `src-tauri/src/lib.rs`), so it groups with your pinned button however it was started, including the relaunch after an update. The updater also runs `ie4uinit.exe -show` after installing to refresh Windows' icon cache. A test (`app_id_matches_bundle_identifier`) fails the build if `APP_USER_MODEL_ID` and the `identifier` in tauri.conf.json ever differ. Pins made before 0.2.8 have no app ID; unpin and re-pin them once.

## The rename (0.1.27)

The app was called Patriot Industries Companion before 0.1.27. It now installs as **Bastion** (`bastion.exe`, Start menu "Bastion"). The app's internal id stayed `com.patriotindustries.companion` until 0.2.23, when it became `com.patriotindustries.bastion` (see "One app, with an admin mode"). The first time Bastion starts, it closes and uninstalls the old copy (backing up the data folder first) and moves the Start-with-Windows entry. The updater accepts both `bastion*.zip` and the old `patriot-industries-companion*.zip` names.

## Notes

- Release builds use `lto = "thin"` and `codegen-units = 16` (root `Cargo.toml`) so updates compile faster. For a fully optimized public build, set `lto = true` and `codegen-units = 1`.

- Item names come from the Star Citizen Wiki API (api.star-citizen.wiki). Credit is required in public projects, and commercial use isn't allowed.

- Fan-made tool, not affiliated with Cloud Imperium Games or Roberts Space Industries.
- Market data is crowd-sourced by UEX Corp and can be out of date.

## Logo and font

The logo is a red outline shield with the BASTION wordmark. The wordmark uses Barlow Semi Condensed Bold, bundled in `ui/fonts/` under the SIL Open Font License (`ui/fonts/OFL-Barlow.txt`). App icons are in `src-tauri/icons/` (navy tile, thicker line at small sizes); the installer images are `src-tauri/installer/sidebar.bmp` and `header.bmp`.
