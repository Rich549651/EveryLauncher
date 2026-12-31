import { normalize } from 'node:path';
import { crc32 } from 'node:zlib';
import { AppError } from '../../errors';
import { findKey, parseBinary, serializeBinary, VdfError, type VdfNode } from '../vdf/binary';

type Entry = Extract<VdfNode, { type: 'map' }>;

/** A valid file with no shortcuts: what Steam itself writes (13 bytes). */
export const EMPTY_SHORTCUTS = serializeBinary([{ type: 'map', key: Buffer.from('shortcuts'), value: [] }]);

export interface ShortcutSpec {
  name: string;
  exe: string;
  startDir: string;
  launchOptions: string;
  /** The `.desktop` file it came from, as Steam records it. */
  shortcutPath?: string;
  icon?: string;
  /** For EveryLauncher itself, which is not one of the games we manage. */
  standalone?: boolean;
}

export interface ShortcutChanges {
  add?: readonly ShortcutSpec[];
  update?: readonly { appId: number; spec: Omit<ShortcutSpec, 'name'> }[];
  remove?: readonly number[];
}

export interface Ownership {
  /** App ids we recorded when we added them. */
  ledgerIds: ReadonlySet<number>;
  shimsDir: string;
}

/** Parses and proves we can reproduce the file exactly before anyone relies on the result. */
export function parseShortcuts(data: Buffer): VdfNode[] {
  let root: VdfNode[];
  try {
    root = parseBinary(data);
  } catch (error) {
    if (error instanceof VdfError) throw new AppError('bad-file', `shortcuts.vdf could not be read: ${error.message}.`);
    throw error;
  }
  if (!serializeBinary(root).equals(data)) {
    throw new AppError('bad-file', 'shortcuts.vdf uses a format EveryLauncher cannot reproduce exactly.');
  }
  entriesOf(root);
  return root;
}

export function entriesOf(root: readonly VdfNode[]): Entry[] {
  const list = findKey(root, 'shortcuts');
  if (list?.type !== 'map' || !list.value.every((node) => node.type === 'map')) {
    throw new AppError('bad-file', 'shortcuts.vdf does not contain a shortcut list.');
  }
  return list.value as Entry[];
}

export function appIdOf(entry: Entry): number | null {
  const node = findKey(entry.value, 'appid');
  return node?.type === 'uint32' ? node.value : null;
}

export function nameOf(entry: Entry): string {
  const node = findKey(entry.value, 'appname');
  return node?.type === 'string' ? node.value.toString('utf8') : '';
}

/** Whether this starts just this program, as when the user added it in Steam. */
export function startsPlainly(entry: Entry, exe: string): boolean {
  const text = (key: string) => {
    const node = findKey(entry.value, key);
    return node?.type === 'string' ? node.value.toString('utf8') : '';
  };
  return text('exe').replace(/^"([^"]*)"$/, '$1') === exe && text('LaunchOptions').trim() === '';
}

/** The `.desktop` file a shortcut was made from. */
export function shimOf(entry: Entry): string | null {
  const node = findKey(entry.value, 'ShortcutPath');
  return node?.type === 'string' ? normalize(node.value.toString('utf8').replace(/^"([^"]*)".*$/s, '$1')) : null;
}

/**
 * Ours only if the ledger knows the id AND it came from one of our shims. A matching name is not enough.
 * Steam unpacks a `.desktop` file into exe and arguments, and keeps its path in ShortcutPath, so that
 * is checked as well as exe (which entries written directly by us use).
 */
export function isOurs(entry: Entry, { ledgerIds, shimsDir }: Ownership): boolean {
  const appId = appIdOf(entry);
  if (appId === null || !ledgerIds.has(appId)) return false;
  const root = `${normalize(shimsDir).replace(/\/$/, '')}/`;
  return ['ShortcutPath', 'exe'].some((key) => {
    const node = findKey(entry.value, key);
    if (node?.type !== 'string') return false;
    return normalize(node.value.toString('utf8').replace(/^"([^"]*)".*$/s, '$1')).startsWith(root);
  });
}

export function mergeShortcuts(data: Buffer, changes: ShortcutChanges, owner: Ownership): { data: Buffer; added: number[] } {
  const root = parseShortcuts(data);
  const before = entriesOf(root);
  const foreignBefore = foreignBytes(before, owner);

  const ownedById = (appId: number): Entry => {
    const matches = before.filter((entry) => appIdOf(entry) === appId);
    if (matches.length !== 1 || !isOurs(matches[0]!, owner)) {
      throw new AppError('conflict', 'That shortcut was not created by EveryLauncher, so it was left alone.');
    }
    return matches[0]!;
  };

  const removed = new Set((changes.remove ?? []).map(ownedById));
  for (const { appId, spec } of changes.update ?? []) {
    const entry = ownedById(appId);
    setString(entry, 'exe', quote(spec.exe));
    setString(entry, 'StartDir', quote(spec.startDir));
    setString(entry, 'LaunchOptions', spec.launchOptions);
  }

  const used = new Set(before.map(appIdOf));
  const added: number[] = [];
  const fresh = (changes.add ?? []).map((spec) => {
    const appId = newAppId(spec, used);
    used.add(appId);
    added.push(appId);
    const entry = newEntry(appId, spec);
    if (!spec.standalone && !isOurs(entry, { ...owner, ledgerIds: new Set([appId]) })) {
      throw new AppError('internal', 'We could not recognise this shortcut as ours later, so nothing was written.');
    }
    return entry;
  });

  const after = [...before.filter((entry) => !removed.has(entry)), ...fresh];
  after.forEach((entry, index) => (entry.key = Buffer.from(String(index))));
  const list = findKey(root, 'shortcuts') as Entry;
  list.value = after;
  const output = serializeBinary(root);

  // Last line of defence: re-read our own output and compare everyone else's entries byte for byte.
  // New entries come last, and are the only ones that are left out.
  const written = entriesOf(parseShortcuts(output));
  const foreignAfter = foreignBytes(written.slice(0, before.length - removed.size), owner);
  if (written.length !== after.length || foreignAfter.length !== foreignBefore.length || !foreignAfter.every((b, i) => b.equals(foreignBefore[i]!))) {
    throw new AppError('internal', 'The merge would have changed other shortcuts, so nothing was written.');
  }
  return { data: output, added };
}

function foreignBytes(entries: readonly Entry[], owner: Ownership): Buffer[] {
  return entries.filter((entry) => !isOurs(entry, owner)).map((entry) => serializeBinary(entry.value));
}

function newAppId(spec: ShortcutSpec, used: ReadonlySet<number | null>): number {
  let id = (crc32(quote(spec.exe) + spec.name) | 0x80000000) >>> 0;
  while (used.has(id)) id = ((id + 1) | 0x80000000) >>> 0;
  return id;
}

function quote(path: string): string {
  if (path.includes('"')) throw new AppError('invalid-request', 'Shortcut paths cannot contain quotes.');
  return `"${path}"`;
}

function setString(entry: Entry, key: string, value: string): void {
  const node = findKey(entry.value, key);
  if (!node) entry.value.push({ type: 'string', key: Buffer.from(key), value: Buffer.from(value) });
  else if (node.type === 'string') node.value = Buffer.from(value);
  else throw new AppError('bad-file', `Shortcut field ${key} has an unexpected type.`);
}

function newEntry(appId: number, spec: ShortcutSpec): Entry {
  const text = (key: string, value = ''): VdfNode => ({ type: 'string', key: Buffer.from(key), value: Buffer.from(value) });
  const int = (key: string, value = 0): VdfNode => ({ type: 'uint32', key: Buffer.from(key), value });
  // Same fields and order as the current Steam client.
  return {
    type: 'map',
    key: Buffer.alloc(0),
    value: [
      int('appid', appId), text('appname', spec.name), text('exe', quote(spec.exe)),
      text('StartDir', quote(spec.startDir)), text('icon', spec.icon), text('ShortcutPath', spec.shortcutPath),
      text('LaunchOptions', spec.launchOptions), int('IsHidden'), int('AllowDesktopConfig', 1),
      int('AllowOverlay', 1), int('OpenVR'), int('Devkit'), text('DevkitGameID'),
      int('DevkitOverrideAppID'), int('LastPlayTime'), text('FlatpakAppID'), text('sortas'),
      { type: 'map', key: Buffer.from('tags'), value: [] },
    ],
  };
}
