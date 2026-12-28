import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { StoreAdapter } from '../adapter';
import { createClientStore, type ClientConfig, type ClientOptions } from '../client';
import { findGames, type EaGame } from './games';

/** Wine keeps this folder as a link that Linux cannot follow, so it is only used as a Windows path. */
const PROGRAMS = 'C:\\Program Files\\Electronic Arts\\EA Desktop\\EA Desktop';

const EA: ClientConfig<EaGame> = {
  id: 'ea',
  name: 'EA',
  clientName: 'EA App',
  label: 'the EA App',
  folder: 'drive_c/Program Files/Electronic Arts/EA Desktop',
  /** Each version is in a folder of its own. */
  isSetUp: async (folder) => {
    const versions = await readdir(folder).catch(() => []);
    const found = await Promise.all(versions.map((name) => stat(join(folder, name, 'EA Desktop/EADesktop.exe')).then(() => true, () => false)));
    return found.includes(true);
  },
  isClient: (file) => !/EABackgroundService\.exe$/i.test(file),
  installer: {
    /** Replaced with every release, so it cannot be pinned. It only ever comes from EA, over HTTPS. */
    url: 'https://origin-a.akamaihd.net/EA-Desktop-Client-Download/installer-releases/EAappInstaller.exe',
    install: ['/quiet', '/norestart'],
    repair: ['/repair', '/quiet', '/norestart'],
    busy: (file) => /^VC\//i.test(file),
  },
  open: [`${PROGRAMS}\\EADesktop.exe`],
  play: ({ contentIds }) => [`${PROGRAMS}\\EALauncher.exe`, `origin2://game/launch?offerIds=${contentIds.join(',')}&autoDownload=1`],
  findGames,
  window: { title: 'EA', minWidth: 900, button: { right: 60, top: 20 } },
};

export const createEaStore = (options: ClientOptions): StoreAdapter => createClientStore(EA, options);
