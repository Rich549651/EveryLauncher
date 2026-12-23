import { readdir } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { z } from 'zod';

/** From Epic's game details. */
export const saveRulesSchema = z.object({ folder: z.string().min(1), include: z.string().optional(), exclude: z.string().optional() });
export type SaveRules = z.infer<typeof saveRulesSchema>;

/** Rules are suffixes, wildcards, or folders ending in a slash, separated by commas. */
export function saveFilter({ include, exclude }: SaveRules): (path: string) => boolean {
  const parse = (list: string | undefined) => (list ?? '').split(',').map((p) => p.trim().replace(/\\/g, '/').toLowerCase()).filter(Boolean);
  const test = (pattern: string, path: string) =>
    (pattern.endsWith('/') && path.startsWith(pattern)) ||
    path.endsWith(pattern) ||
    new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`, 's').test(path);
  const [included, excluded] = [parse(include), parse(exclude)];
  return (path) => {
    const lower = path.toLowerCase();
    return (included.length === 0 || included.some((p) => test(p, lower))) && !excluded.some((p) => test(p, lower));
  };
}

/** Turns Epic's description of the save folder into a path, or null if that is not possible or not safe. */
export async function saveFolder(template: string, places: { home: string; install: string; account: string }): Promise<string | null> {
  const known: Record<string, string> = {
    appdata: join(places.home, 'AppData/Local'),
    userdir: join(places.home, 'Documents'),
    usersavedgames: join(places.home, 'Saved Games'),
    installdir: places.install,
    epicid: places.account,
  };
  const path = join(template.replace(/\\/g, '/').replace(/\{(\w+)\}/g, (all, name: string) => known[name.toLowerCase()] ?? all));
  if (/[{}%]/.test(path)) return null;
  for (const [root, isHome] of [[places.install, false], [places.home, true]] as const) {
    const parts = relative(root, path).split(sep).filter(Boolean);
    if (parts[0] === '..' || path === root) continue;
    // Never a shared folder such as Documents or AppData/Local as a whole.
    if (isHome && parts.length < (parts[0]!.toLowerCase() === 'appdata' ? 3 : 2)) return null;
    return matchCase(root, parts);
  }
  return null;
}

/** Windows ignores case, so use folders that exist already. */
async function matchCase(root: string, parts: readonly string[]): Promise<string> {
  let path = root;
  for (const part of parts) {
    const names = await readdir(path).catch((): string[] => []);
    const name = names.includes(part) ? part : names.find((n) => n.toLowerCase() === part.toLowerCase());
    path = join(path, name ?? part);
  }
  return path;
}
