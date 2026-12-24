import { utimes } from 'node:fs/promises';
import { z } from 'zod';
import { scan } from '../../saves/files';
import { findFolder, windowsFolders } from '../saves';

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

export function saveFolder(template: string, places: { home: string; install: string; account: string }): Promise<string | null> {
  const { local, documents, savedGames } = windowsFolders(places.home);
  const values = { appdata: local, userdir: documents, usersavedgames: savedGames, installdir: places.install, epicid: places.account };
  return findFolder(template, /\{(\w+)\}/g, values, places);
}

/** Epic names saves after their newest file, so a fresh date makes this one the newest everywhere. */
export async function stampNewest(transfer: string, versions: readonly string[]): Promise<string> {
  const newest = Math.max(0, ...versions.map(versionTime).filter((time) => !Number.isNaN(time)));
  const time = Math.max(Math.floor(Date.now() / 1000) * 1000, newest + 2000);
  for (const { from } of (await scan(transfer)).files) await utimes(from, time / 1000, time / 1000);
  return versionName(time);
}

/** Epic's names are UTC times, as in 2024.01.31-18.05.59. */
export const versionName = (time: number) => new Date(time).toISOString().slice(0, 19).replace('T', '-').replace(/(\d{4})-(\d\d)-(\d\d)/, '$1.$2.$3').replace(/:/g, '.');
export function versionTime(name: string): number {
  const [year, month, day, ...time] = name.split(/[.-]/);
  return Date.parse(`${year}-${month}-${day}T${time.join(':')}Z`);
}
