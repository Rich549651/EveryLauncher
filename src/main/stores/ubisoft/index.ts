import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { StoreAdapter } from '../adapter';
import { createClientStore, type ClientConfig, type ClientGame, type ClientOptions } from '../client';
import { findGames } from './games';

const PROGRAM = 'C:\\Program Files (x86)\\Ubisoft\\Ubisoft Game Launcher\\UbisoftConnect.exe';

const UBISOFT: ClientConfig<ClientGame> = {
  id: 'ubisoft',
  name: 'Ubisoft',
  clientName: 'Ubisoft Connect',
  label: 'Ubisoft Connect',
  folder: 'drive_c/Program Files (x86)/Ubisoft/Ubisoft Game Launcher',
  isSetUp: (folder) => stat(join(folder, 'upc.exe')).then(() => true, () => false),
  /** Games are installed to a folder in here too, and the services keep running. */
  isClient: (file) => /^(upc|UbisoftConnect|UbisoftGameLauncher(64)?|UplayWebCore)\.exe$/i.test(file),
  installer: {
    /** Replaced with every release, so it cannot be pinned. It only ever comes from Ubisoft, over HTTPS. */
    url: 'https://static3.cdn.ubi.com/orbit/launcher_installer/UbisoftConnectInstaller.exe',
    install: ['/S'],
    repair: ['/S'],
  },
  open: [PROGRAM],
  play: ({ id }) => [PROGRAM, `uplay://launch/${id}/0`],
  findGames,
};

export const createUbisoftStore = (options: ClientOptions): StoreAdapter => createClientStore(UBISOFT, options);
