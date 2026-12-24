# EveryLauncher

Controller-first multi-store game launcher for SteamOS Game Mode. Unifies Epic Games, EA App, and Ubisoft Connect in one client and adds installed games (with artwork) as non-Steam shortcuts.

## Dev & Deploy Environment
- **Dev host:** Windows 11 + VS Code + WSL 2. WSL 2 has no native `/dev/input` gamepads—test navigation locally with keyboard bindings, and test real controller input and Game Mode on the Steam Deck over SSH.
- **Packaging:** Single Linux AppImage (`EveryLauncher.AppImage`) deployed to `~/Applications/EveryLauncher.AppImage`. Do not use Flatpak (avoids sandbox friction with Steam `userdata` and Proton runners).
- **Shared `~/Applications/` folder:** May already contain EmuDeck and emulator AppImages (e.g., `EmuDeck.AppImage`, `ES-DE.AppImage`). Only write or replace `EveryLauncher.AppImage`—never modify or delete other files in `~/Applications/`.
- **Machine-specific overrides:** Read SSH host, LAN IP, and local test account notes from `CLAUDE.local.md`. Never hardcode personal hostnames, IPs, or Steam IDs in source code.

## SteamOS Runtime Constraints
- **Read-only OS root:** SteamOS updates wipe changes outside `/home`. Do not rely on global system packages. Keep managed helper binaries, virtualenvs, configs, and Proton prefixes in user space (e.g., `~/.local/share/EveryLauncher/` or bundled inside the AppImage).
- **Python:** `/usr/bin/python3` is available on SteamOS, though third-party packages (such as `ValvePython/vdf`) must not be assumed installed globally—either implement binary VDF read/write in Node/TypeScript or bundle Python dependencies.
- **Store/runner CLIs:** Do not assume `legendary` or `umu-run` exist on the default `PATH` (especially in non-login SSH shells). Check `~/.local/bin` and `~/.local/share/EveryLauncher/bin` at runtime, and design a managed/bundled tool flow.
- **Multiple Steam accounts:** `~/.local/share/Steam/userdata/` can contain multiple AccountID directories. Never hardcode a user ID or blindly pick the first folder. Read `~/.local/share/Steam/config/loginusers.vdf` (text VDF; use `MostRecent "1"` when present, otherwise the newest `timestamp`, because SteamOS 3.9 omits `MostRecent`; never guess on a tie) and convert SteamID64 to 32-bit AccountID via `SteamID64 - 76561197960265728` using BigInt, or prompt the user to choose an account.
- **Existing `shortcuts.vdf`:** Emulation setups such as EmuDeck also write to `shortcuts.vdf`. **Always create a timestamped backup and merge/append non-destructively.** Never overwrite the entire file, and block direct binary writes while the Steam client is running.

## Architecture & Stack
- **Shell & UI:** Electron + Svelte 5 + TypeScript (electron-vite, electron-builder) targeting `1280x800` fullscreen/borderless Game Mode.
- **Input model:** HTML5 Gamepad API for D-pad, analog sticks, face buttons (`A`/`B`/`X`/`Y`), and bumpers (`LB`/`RB`). Mirror D-pad + `A`/`B` to Arrow keys + `Enter`/`Escape` so every screen is testable in WSL without a gamepad.
- **UI constraints:** Zero mouse-only dialogs, drag-and-drop requirements, or hover-only states. Keep clear, high-contrast focus rings on every interactive element.
- **IPC boundary:** Keep filesystem access, child-process spawning, VDF parsing/writing, and credential storage in the Electron main process behind a typed `contextBridge` preload API (`contextIsolation: true`, `nodeIntegration: false`).

## Store Adapters (Unified Interface)
Place all storefronts behind a common adapter interface (`auth`, `getLibrary`, `install`, `uninstall`, `launch`, `scanInstalled`, `getStatus`):
- **Epic Games:** Wrap the `legendary` CLI (`auth`, `list`, `install`, `launch`). Handle the browser/authorization-code login flow with controller-friendly instructions.
- **EA App:** Dedicated Proton/GE-Proton prefix managed via `umu-run` hosting the official Windows `EA App` (`EADesktop.exe`). Provide installer launch + repair action, scan installed titles inside the prefix, and launch games sharing the launcher prefix via `STEAM_COMPAT_DATA_PATH`.
- **Ubisoft Connect:** Same prefix-launcher pattern for `Ubisoft Connect` (`upc.exe`), sharing its launcher prefix.
- **Secrets:** Never log, echo, or commit passwords, OAuth tokens, or SteamGridDB API keys. Store auth state in user config only.

## Steam Shortcuts & Artwork
- **Adding shortcuts, Steam running (always true in Game Mode):** Use `/usr/bin/steamos-add-to-steam`, then read `shortcuts.vdf` back to learn the real `appid`. Never retry automatically after a timeout. Tested on SteamOS 3.9: a `.desktop` file is unpacked into `exe` + `LaunchOptions`, its path is kept in `ShortcutPath`, and Steam picks an `appid` that cannot be predicted.
- **Adding shortcuts, Steam closed:** Go through `src/main/steam/shortcuts/writer.ts` and `merge.ts`, which read/write `~/.local/share/Steam/userdata/<ACCOUNT_ID>/config/shortcuts.vdf` (binary VDF) only while Steam is closed, using a timestamped backup and atomic write/rename.
- **Grid artwork:** SteamGridDB when an API key is configured, otherwise the store's own images. Never replace a picture we did not write (`src/main/steam/artwork.ts` keeps hashes). Save artwork into `~/.local/share/Steam/userdata/<ACCOUNT_ID>/config/grid/` using the AppID read back from `shortcuts.vdf` (`<appId>`, `<appId>p`, `<appId>_hero`, `<appId>_logo`).
- **On-screen keyboard:** Steam sets `GTK_IM_MODULE=Steam`, which makes Chromium insert typed characters twice. `avoidDoubleTyping` in `src/main/runtime/env.ts` handles it; keep it ahead of Electron's startup.
- **Steam runtime env hygiene:** When launching `EveryLauncher.AppImage` or external binaries from Game Mode, strip/sanitize Steam-injected `LD_LIBRARY_PATH` / `LD_PRELOAD` if they interfere with AppImage or subprocess execution.

## Commands & Workflow
- Node comes from nvm (`nvm use` reads `.nvmrc`).
  - Dev preview: `npm run dev`
  - Typecheck/lint: `npm run check`
  - Unit tests: `npm test`
  - End-to-end tests (headless, 1280x800): `npm run test:e2e`
  - Build AppImage: `npm run dist` (always `dist/EveryLauncher.AppImage`)
- Electron in WSL needs system libraries once: `sudo apt install libnss3 libasound2t64`
- TypeScript stays on 6.0 until typescript-eslint supports 7.
- **Status:** Milestone 2 in progress. GOG has the same features as Epic, and Amazon has them apart from cloud saves. Epic sign-in, library, install, update, launch, cloud saves, uninstall and adding to Steam and artwork are real; removing shortcuts is not built yet. EA and Ubisoft are demo data (`src/main/stores/mock/`). Setting `EVERYLAUNCHER_DEMO_STATE=ready` makes Epic a demo store too.
- Stores whose games we download ourselves share `src/main/stores/managed.ts` (library cache, installs, updates, launch) and `installs.ts` (unfinished downloads); a store only implements `StoreClient`. Sign-in pages go through `stores/login.ts`.
- GOG: `gogdl` (pinned in `tools.ts`) only signs in and downloads. The library, versions, artwork and cloud saves use GOG's web services in `stores/gog/api.ts`, and what is installed is recorded in `state/gog-installed.json`. `gogdl` compares with its stored manifest, so that must be deleted with the game. Stop it with SIGINT to the main process only (`graceful: 'leader'`). After a download, `stores/gog/setup.ts` runs GOG's own setup tool in the game's prefix; without it DOSBox games close at once because their settings stay in `gog-support/`. Its `/supportDir` is `gog-support` itself, not the game's folder in it. That step can write starter files into the save folder, which `SaveSync.afterInstall` and `duringUpdate` account for. DLC is not handled yet.
- Amazon: we talk to its web services ourselves (`stores/amazon/api.ts`) instead of using `nile`, which exits with 0 on every failure and records a game as installed even when files are missing. `download.ts` checks the SHA-256 of every file and resumes inside a file; `manifest.ts` verifies Amazon's signature and unpacks xz with `/usr/bin/python3`. `amazon/files/<id>.json` holds what each file should contain, empty while that is uncertain. Games describe themselves in `fuel.json` (JSON5). Amazon has no cloud saves. `amazon/auth.json` is a secret.
- Game pages: descriptions, facts, wide art and screenshots come from GOG's public games database (`src/main/artwork/details.ts`), which covers all stores by the store's own game id; Epic's own descriptions are mostly just the title. Its `logo` pictures are title cards, not transparent logos. The page only loads pictures through `cover://art|hero|shot|thumb/<store>/<id>`. Wrap controls that replace each other in `data-group`, so focus stays among them.
- `legendary` is pinned with a checksum in `src/main/runtime/tools.ts`. It exits with 0 even when sign-in fails, so check its stored state instead. It also marks a game as installed when its downloader crashes, so `Legendary.install` requires the "All done" line. An interrupted update leaves mixed files, so `epic-partials.json` records it (`from`), Play is blocked, and a crashed one is finished with `repair`. Cancel it with SIGINT to the process group, which keeps the download resumable.
- Steam shortcuts start `EveryLauncher.AppImage --run <store>:<id>`, which plays the game without a window and only opens one to show an error. It can run next to the main app, so anything both use needs `runtime/lock.ts`.
- Steam's "Exit game" sends SIGTERM to every process at once, including the one that serves the AppImage's files. `packaging/launch.sh` therefore runs the app from a copy in `~/.local/share/EveryLauncher/app/<build>/`, made once per build. Work that must happen on exit goes through `runtime/exit.ts` and must be synchronous.
- Games run through `umu-run` (pinned in `tools.ts`), started by `src/main/runtime/proton.ts`, not by `legendary launch`, which exits at once. `legendary launch --json` output contains a one-time token: never log it. Prefixes in `prefixes/<store>/<id>` can hold saved games, so uninstalling keeps them.
- Cloud saves: `src/main/saves/sync.ts` is shared by all stores and is the only code that touches a real save folder, always after a backup in `saves/<store>/<id>/backups/`. A store only implements `SaveSource`, which moves files between its cloud and a transfer folder. `legendary` has no conflict detection, deletes local files before downloading and hides failed uploads, so never point it at the real folder; uploads are confirmed by downloading them again. Steam's "Exit game" leaves no time to upload, so that happens the next time the game or the app starts.
- Games go in `EveryLauncher/Epic/` or `EveryLauncher/GOG/` under `~/Games` or a mounted drive. Never install into, or delete, a folder the app did not create.
- **Git hygiene:** `.gitignore` must exclude `CLAUDE.local.md`, `.claude/settings.local.json`, `node_modules/`, `dist/`, `.env`, local auth caches, and `shortcuts.vdf` backups.
- **Verification rule:** Confirm full keyboard reachability (`Arrow` keys, `Enter`, `Escape`) with zero focus traps before calling a UI change complete; flag real gamepad, Game Mode, and Proton checks as requiring a Steam Deck deploy test.