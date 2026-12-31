<p align="center"><img src="src/main/assets/wide.png" alt="EveryLauncher: all your games in one place" width="720"></p>

EveryLauncher brings your Epic Games, GOG, Amazon Games, EA and Ubisoft games together on the Steam Deck. You can install and play them with a controller, without leaving Game Mode, and add them to your Steam library with artwork.

![The library, with games from several stores](docs/images/library.png)

<sub>The games in these pictures are invented.</sub>

- [What it can do](#what-it-can-do)
- [Install](#install)
- [Getting started](#getting-started)
- [Everyday use](#everyday-use)
- [Update or uninstall](#update-or-uninstall)
- [Problems](#problems)
- [Development](#development)

## What it can do

| | Epic Games | GOG | Amazon Games | EA | Ubisoft |
|---|:---:|:---:|:---:|:---:|:---:|
| Games shown | All you own | All you own | All you own | Installed | Installed |
| Install, update and uninstall | ✓ | ✓ | ✓ | In the EA App | In Ubisoft Connect |
| Play | ✓ | ✓ | ✓ | ✓ | ✓ |
| Add to Steam, with artwork | ✓ | ✓ | ✓ | ✓ | ✓ |
| Cloud saves | ✓ | ✓ | – | By the EA App | By Ubisoft Connect |
| Save backups | ✓ | ✓ | – | – | – |
| Add-ons (DLC) | ✓ | – | – | In the EA App | In Ubisoft Connect |

Cloud saves and add-ons depend on what each game offers.

## Install

You need a Steam Deck, or another device with SteamOS 3, and an internet connection.

1. Hold the power button and choose **Switch to Desktop**.
2. Download `EveryLauncher.AppImage` from the [Releases page](../../releases/latest).
3. Open your Downloads folder and double-click the file. When SteamOS asks whether you want to launch it, choose **Launch**.
   If nothing happens, right-click the file, choose **Properties > Permissions**, allow it to be executed, and try again.
4. Choose **Install**.
5. Return to Game Mode. EveryLauncher is in your library under non-Steam games.

![The installer](docs/images/install.png)

This one file is the whole app. Installing copies it to `~/Applications` and adds it to the application menu and your Steam library. It needs no password and does not change the system, so SteamOS updates do not remove it.

## Getting started

### Controls

| Button | What it does | Keyboard |
|---|---|---|
| D-pad or left stick | Move | Arrow keys |
| A | Select | Enter |
| B | Back | Escape |
| X | Quick action, such as Play or Install | X |
| Y | Filter the library | Y |
| LB and RB | Change tab | Q and E |

The bar at the bottom always shows what the buttons do.

### Epic Games, GOG and Amazon Games

1. Go to **Stores** and choose **Sign in**.
2. Sign in on the store's own page. Press **Steam + X** for the on-screen keyboard.
3. Your games appear in the **Library**.

![The stores](docs/images/stores.png)

### EA and Ubisoft

These games need the store's own Windows app, which EveryLauncher sets up for you.

1. In Steam, install **Proton Experimental** (Library > Tools), if you do not have it yet.
2. In **Stores**, choose **Set up EA App** or **Set up Ubisoft Connect**. This takes a few minutes.
3. Sign in and install your games in the window that opens, then close it.
4. The games appear in the **Library**.

These apps are made for a mouse. While one is open, the Steam Deck's controls work as a mouse, and so do Xbox controllers:

| Xbox controller | |
|---|---|
| Right stick | Move the pointer |
| Right trigger, left trigger | Click, right-click |
| Left stick | Scroll |
| X | On-screen keyboard |

## Everyday use

![The page of a game](docs/images/game.png)

- **Install:** open a game, choose **Install**, then choose the internal storage or an SD card. A download that was cancelled or interrupted can be resumed later. An SD card has to be formatted by SteamOS.
- **Play:** choose **Play**. The first start of a game takes longer, because Proton is being prepared.
- **Add to Steam:** choose **Add to Steam** on the page of an installed game. You can then start it from Steam like any other game.
- **Remove from Steam:** the shortcut disappears after the next restart, because Steam only lets go of it when it starts.
- **Cloud saves:** saves are synced before and after you play. If they changed in two places, you choose which one to keep.
- **Save backups:** go back to an earlier save on the page of a game. EveryLauncher copies your save before and after you play and keeps the last five of each kind.
- **Better artwork:** enter a free [SteamGridDB](https://www.steamgriddb.com/profile/preferences/api) key in **Settings** to get more pictures for games you add to Steam. Pictures that you chose yourself are never replaced.

![Settings](docs/images/settings.png)

### Where things are kept

| | |
|---|---|
| Games | `~/Games/EveryLauncher`, or `EveryLauncher` on the drive you chose |
| Settings, sign-ins, save backups and Windows folders | `~/.local/share/EveryLauncher` |

Your passwords are never stored: you type them on the store's own page. The sign-ins are only kept on your device.

## Update or uninstall

**Update:** close EveryLauncher, download the new version and open it as before. Choose **Update**. Your games, saves, sign-ins and shortcuts are kept.

**Uninstall:**

1. In EveryLauncher, uninstall your games and remove them from Steam.
2. In Desktop Mode, delete `~/Applications/EveryLauncher.AppImage` and `~/.local/share/applications/everylauncher.desktop`.
3. Remove EveryLauncher from your Steam library.
4. To delete everything else too, delete `~/.local/share/EveryLauncher`. **This also deletes saved games** that are not in a store's cloud, and the EA App and Ubisoft Connect with the games in them.

## Problems

- **Steam calls it “EveryLauncher.AppImage”:** this happens when it was added to Steam by hand. Change the name in its **Properties** in Steam. For the artwork, choose **Add EveryLauncher to Steam** in **Settings**.
- **Artwork is missing in Steam:** restart Steam or your device.
- **A game closes at once:** try again, and restart the device if that does not help. Some games do not work with Proton, for example because of their anti-cheat software. [ProtonDB](https://www.protondb.com) shows what others found.
- **The EA App or Ubisoft Connect does not start:** choose **Repair** in **Stores**.
- **A sign-in has expired:** sign out in **Stores** and sign in again.

If you report a problem, do not include the contents of `~/.local/share/EveryLauncher`: it holds your sign-ins.

## Unofficial project

EveryLauncher is not affiliated with, endorsed by or supported by Valve, Epic Games, GOG, Amazon, Electronic Arts or Ubisoft. Their names and trademarks belong to their owners.

Some features use store services that have no official public interface, so they can stop working at any time. Use it at your own risk, and only with games you own.

It builds on [legendary](https://github.com/derrod/legendary), [gogdl](https://github.com/Heroic-Games-Launcher/heroic-gogdl) and [umu-launcher](https://github.com/Open-Wine-Components/umu-launcher), which it downloads when they are needed.

## Development

EveryLauncher is made with Electron, Svelte and TypeScript.

```bash
nvm install          # Node version from .nvmrc
npm ci
sudo apt install libnss3 libasound2t64   # Ubuntu/WSL, needed by Electron
npm run dev
```

| Command | Purpose |
|---|---|
| `npm run check` | Types, Svelte checks and lint |
| `npm run dist` | Build `dist/EveryLauncher.AppImage` |
| `npx electron packaging/art/render.mjs` | Draw the icon and artwork again |

## License

[MIT](LICENSE)
