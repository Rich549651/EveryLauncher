import { homedir } from 'node:os';
import { join } from 'node:path';

/** Resolved at runtime. The overrides exist for tests and never point at real data by default. */
export function resolvePaths(env: NodeJS.ProcessEnv, home = homedir()) {
  const data = env['EVERYLAUNCHER_DATA_DIR'] ?? join(home, '.local/share/EveryLauncher');
  const base = env['EVERYLAUNCHER_HOME'] ?? home;
  return {
    data,
    /** See install.ts. */
    app: {
      target: join(base, 'Applications/EveryLauncher.AppImage'),
      menuEntry: join(base, '.local/share/applications/everylauncher.desktop'),
      icon: join(data, 'icon.png'),
    },
    steamRoot: env['EVERYLAUNCHER_STEAM_ROOT'] ?? join(home, '.local/share/Steam'),
    config: join(data, 'config'),
    ledger: join(data, 'state/shortcuts.json'),
    bin: join(data, 'bin'),
    epicConfig: join(data, 'epic'),
    epicLibrary: join(data, 'state/epic-library.json'),
    epicPartials: join(data, 'state/epic-partials.json'),
    gogConfig: join(data, 'gog'),
    gogInstalled: join(data, 'state/gog-installed.json'),
    gogLibrary: join(data, 'state/gog-library.json'),
    gogPartials: join(data, 'state/gog-partials.json'),
    gogArtwork: join(data, 'state/gog-artwork.json'),
    eaDownloads: join(data, 'ea'),
    ubisoftDownloads: join(data, 'ubisoft'),
    amazonConfig: join(data, 'amazon'),
    amazonInstalled: join(data, 'state/amazon-installed.json'),
    amazonLibrary: join(data, 'state/amazon-library.json'),
    amazonPartials: join(data, 'state/amazon-partials.json'),
    games: env['EVERYLAUNCHER_GAMES_DIR'] ?? join(home, 'Games/EveryLauncher'),
    prefixes: join(data, 'prefixes'),
    logs: join(data, 'logs'),
    covers: join(data, 'cache/covers'),
    details: join(data, 'cache/details'),
    artworkRecords: join(data, 'state/artwork.json'),
    backups: join(data, 'backups'),
    saves: join(data, 'saves'),
    shims: join(data, 'shims'),
    units: join(home, '.config/systemd/user'),
    electron: join(data, 'electron'),
    electronRun: join(data, 'electron-run'),
  };
}
