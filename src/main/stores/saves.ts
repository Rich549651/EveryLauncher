import { readdir } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';

/** The Windows folders a store can refer to, inside a game's prefix. */
export const windowsFolders = (home: string) => ({
  local: join(home, 'AppData/Local'),
  localLow: join(home, 'AppData/LocalLow'),
  roaming: join(home, 'AppData/Roaming'),
  documents: join(home, 'Documents'),
  savedGames: join(home, 'Saved Games'),
});

/**
 * Turns a store's description of a save folder into a path. Null if it has unknown variables, or
 * lies outside the game's own places. `variable` captures the name of a variable.
 */
export async function findFolder(
  template: string,
  variable: RegExp,
  values: Record<string, string>,
  places: { home: string; install: string },
): Promise<string | null> {
  const path = join(template.replace(/\\/g, '/').replace(variable, (all, name: string) => values[name.toLowerCase()] ?? all)).replace(/\/$/, '');
  if (/[{}%<>?]/.test(path)) return null;
  for (const [root, isHome] of [[places.install, false], [places.home, true]] as const) {
    const parts = relative(root, path).split(sep).filter(Boolean);
    if (parts[0] === '..' || path === root) continue;
    // Never a shared folder such as Documents or AppData/Local as a whole.
    if (isHome && parts.length < (parts[0]!.toLowerCase() === 'appdata' ? 3 : 2)) return null;
    return matchCase(root, parts);
  }
  return null;
}

/** Windows ignores case, so use what exists already. */
export async function matchCase(root: string, parts: readonly string[]): Promise<string> {
  let path = root;
  for (const part of parts) {
    const names = await readdir(path).catch((): string[] => []);
    const name = names.includes(part) ? part : names.find((n) => n.toLowerCase() === part.toLowerCase());
    path = join(path, name ?? part);
  }
  return path;
}
