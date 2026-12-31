# EveryLauncher
Unified non-Steam game installer and launcher for the Steam Deck

Early development: Epic Games, GOG and Amazon Games sign-in, library, installing, updating, playing, uninstalling and adding games to Steam and removing them, with artwork, work. So do add-ons for Epic games, and cloud saves for Epic and GOG, with backups you can go back to. The EA App and Ubisoft Connect can be set up, repaired and opened, and the games they installed can be played and added to Steam.

## Unofficial project
EveryLauncher is not affiliated with, endorsed by or supported by Valve, Epic Games, GOG, Amazon, Electronic Arts or Ubisoft. Their names and trademarks belong to their owners.

Some features use store services that have no official public interface, so they can stop working at any time. Use it at your own risk, and only with games you own.

## Development
```bash
nvm install          # Node version from .nvmrc
npm ci
sudo apt install libnss3 libasound2t64   # Ubuntu/WSL, needed by Electron
npm run dev
```

| Command | Purpose |
|---|---|
| `npm run check` | Types, Svelte checks and lint |
| `npm test` | Unit tests |
| `npm run test:e2e` | Headless Electron tests |
| `npm run dist` | Build `dist/EveryLauncher.AppImage` |

Without a controller, use the arrow keys, Enter (A), Escape (B), X, Y, Q (LB) and E (RB).

## License
[MIT](LICENSE)
