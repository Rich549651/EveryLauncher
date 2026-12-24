import { readdir, realpath, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { gameRefSchema } from '../../../shared/ipc';
import { readIfExists } from '../../runtime/fs';
import { matchCase } from '../saves';

export interface EaGame {
  id: string;
  title: string;
  /** Everything the EA App may know this game by. */
  contentIds: string[];
  installPath: string;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const character = (code: number) => (code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '');
const plain = (xml: string) =>
  xml
    .replace(/<!\[CDATA\[(.*?)\]\]>|&#x([0-9a-f]+);|&#(\d+);|&(\w+);/gis, (all, cdata?: string, hex?: string, decimal?: string, name?: string) =>
      cdata ?? (hex ? character(parseInt(hex, 16)) : decimal ? character(Number(decimal)) : (ENTITIES[name!] ?? all)))
    .trim();
const elements = (xml: string, name: string) =>
  [...xml.matchAll(new RegExp(`<${name}(\\s[^>]*?)?(?<!/)>(.*?)</${name}>`, 'gs'))].map(([, attributes = '', body = '']) => ({ attributes, body }));

/** Older games have UTF-16 files. */
function decode(data: Buffer): string {
  const text = data[0] === 0xff && data[1] === 0xfe ? data.toString('utf16le') : data[0] === 0xfe && data[1] === 0xff ? Buffer.from(data).swap16().toString('utf16le') : data.toString('utf8');
  return text.replace(/^\ufeff/, '').replace(/<!--.*?-->/gs, '');
}

/** What a game says about itself in `installerdata.xml`. Null when that is of no use. */
export function parseInstallerData(data: Buffer, folder: string): { contentIds: string[]; title: string; programs: string[] } | null {
  const xml = decode(data.length % 2 && data[0] === 0xfe ? data.subarray(0, -1) : data);
  const contentIds = [...new Set(elements(xml, 'contentIDs').flatMap(({ body }) => elements(body, 'contentID')).map(({ body }) => plain(body)))]
    .filter((id) => gameRefSchema.shape.id.safeParse(id).success);
  if (contentIds.length === 0) return null;
  const titles = elements(xml, 'gameTitles').flatMap(({ body }) => elements(body, 'gameTitle')).filter(({ body }) => plain(body));
  const title = titles.find(({ attributes }) => /locale\s*=\s*["']en_US["']/i.test(attributes)) ?? titles[0];
  const programs = elements(xml, 'launcher')
    .filter(({ body }) => plain(elements(body, 'trial')[0]?.body ?? '') !== '1')
    // The part in brackets is a registry value that holds the game's own folder.
    .flatMap(({ body }) => elements(body, 'filePath').map((path) => plain(path.body).replace(/^\[[^\]]*\]/, '')))
    .filter(Boolean);
  return { contentIds, title: title ? plain(title.body) : folder, programs };
}

/** The folders games were installed to, as they are written in Wine's registry file. */
export function installFolders(registry: string): string[] {
  const values = [...registry.matchAll(/^"Install Dir"="((?:[^"\\]|\\.)*)"/gim)].map(([, value]) =>
    value!.replace(/\\x([0-9a-f]{1,4})|\\(.)/gi, (_all, hex?: string, other?: string) => (hex ? String.fromCharCode(parseInt(hex, 16)) : other!)));
  return [...new Set(values.map((value) => value.replace(/[\\/]+$/, '')))];
}

async function toLinux(prefix: string, path: string): Promise<string | null> {
  const [, drive, rest] = /^([a-z]):[\\/](.+)$/is.exec(path) ?? [];
  if (!drive) return null;
  const parts = rest!.split(/[\\/]+/).filter(Boolean);
  if (parts.includes('..')) return null;
  const root = drive.toLowerCase() === 'c' ? join(prefix, 'drive_c') : await realpath(join(prefix, 'dosdevices', `${drive.toLowerCase()}:`)).catch(() => null);
  return root && matchCase(root, parts);
}

/** The games in EA's usual folder, and any that were installed elsewhere. */
export async function findGames(prefix: string): Promise<EaGame[]> {
  const usual = join(prefix, 'drive_c/Program Files/EA Games');
  const registry = (await readIfExists(join(prefix, 'system.reg')))?.toString('utf8') ?? '';
  const folders = [
    ...(await readdir(usual).catch(() => [])).map((name) => join(usual, name)),
    ...(await Promise.all(installFolders(registry).map((path) => toLinux(prefix, path)))),
  ];
  const games = await Promise.all(
    [...new Set(folders)].map(async (installPath): Promise<EaGame | null> => {
      if (!installPath) return null;
      const data = await readIfExists(await matchCase(installPath, ['__Installer', 'installerdata.xml'])).catch(() => null);
      const about = data && parseInstallerData(data, basename(installPath));
      if (!about) return null;
      // This file arrives early in a download. The game itself must be there too.
      const programs = await Promise.all(about.programs.map(async (path) => stat(await matchCase(installPath, path.split(/[\\/]+/).filter(Boolean))).catch(() => null)));
      if (programs.length > 0 && !programs.some((file) => file?.isFile())) return null;
      return { id: about.contentIds[0]!, title: about.title, contentIds: about.contentIds, installPath };
    }),
  );
  return games.filter((game, i): game is EaGame => game !== null && games.findIndex((other) => other?.id === game.id) === i);
}
