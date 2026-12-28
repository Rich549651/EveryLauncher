import { readdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { readIfExists } from '../../runtime/fs';
import type { ClientGame } from '../client';
import { registryText, toLinux } from '../wine';

/** The games Ubisoft Connect has written down in Wine's registry, by their id. */
export function parseInstalls(registry: string): { id: string; title?: string; folder: string }[] {
  const folders = new Map<string, string>();
  const titles = new Map<string, string>();
  for (const section of registry.split(/^(?=\[)/m)) {
    const id = /^\[Software\\\\(?:Wow6432Node\\\\)?(?:Ubisoft\\\\Launcher\\\\Installs\\\\|Microsoft\\\\Windows\\\\CurrentVersion\\\\Uninstall\\\\Uplay Install )(\d{1,10})\]/i.exec(section)?.[1];
    if (!id) continue;
    const value = (name: string) => {
      const text = new RegExp(`^"${name}"="((?:[^"\\\\]|\\\\.)*)"`, 'im').exec(section)?.[1];
      return text && registryText(text).trim();
    };
    const [folder, title] = [value('InstallDir'), value('DisplayName')];
    if (folder) folders.set(id, folder);
    if (title) titles.set(id, title);
  }
  return [...folders].map(([id, folder]) => ({ id, title: titles.get(id), folder }));
}

export async function findGames(prefix: string): Promise<ClientGame[]> {
  const registry = (await readIfExists(join(prefix, 'system.reg')))?.toString('utf8') ?? '';
  const games = await Promise.all(
    parseInstalls(registry).map(async ({ id, title, folder }): Promise<ClientGame | null> => {
      const installPath = await toLinux(prefix, folder);
      // The entry can outlive the game, and while it downloads there are only `uplay_download` and `uplay_install.state`.
      const files = installPath ? await readdir(installPath).catch(() => []) : [];
      return installPath && files.some((file) => !/^uplay_/i.test(file)) ? { id, title: title ?? basename(installPath), installPath } : null;
    }),
  );
  return games.filter((game) => game !== null);
}
