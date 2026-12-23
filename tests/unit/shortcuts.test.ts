import { chmod, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { appIdOf, EMPTY_SHORTCUTS, entriesOf, mergeShortcuts, parseShortcuts } from '../../src/main/steam/shortcuts/merge';
import { Ledger } from '../../src/main/steam/shortcuts/ledger';
import { writeShortcuts, type WriteOptions } from '../../src/main/steam/shortcuts/writer';
import { findKey, serializeBinary, type VdfNode } from '../../src/main/steam/vdf/binary';

const shimsDir = '/home/u/.local/share/EveryLauncher/shims';
const spec = (name: string) => ({ name, exe: `${shimsDir}/${name}.desktop`, startDir: shimsDir, launchOptions: '' });
const raw = (s: string) => Buffer.from(s, 'latin1');

/** Entries in the style of other tools: different key case, unknown fields, broken encoding. */
function foreignFile(): Buffer {
  const entry = (index: number, extra: VdfNode[]): VdfNode => ({
    type: 'map',
    key: raw(String(index)),
    value: [{ type: 'uint32', key: raw('appid'), value: 0x80000000 + index }, ...extra],
  });
  return serializeBinary([{
    type: 'map', key: raw('shortcuts'), value: [
      entry(0, [{ type: 'string', key: raw('AppName'), value: raw('Emu\xff') }, { type: 'string', key: raw('Exe'), value: raw('"/emu"') }]),
      entry(1, [{ type: 'uint64', key: raw('FutureField'), value: 5n }, { type: 'map', key: raw('tags'), value: [{ type: 'string', key: raw('0'), value: raw('fav') }] }]),
    ],
  }]);
}
const bodies = (file: Buffer) => entriesOf(parseShortcuts(file)).map((e) => serializeBinary(e.value));
const owner = (...ids: number[]) => ({ ledgerIds: new Set(ids), shimsDir });

describe('mergeShortcuts', () => {
  it('returns identical bytes when nothing changes', () => {
    expect(mergeShortcuts(foreignFile(), {}, owner()).data).toEqual(foreignFile());
  });

  it('adds, updates and removes without touching foreign entries', () => {
    const before = bodies(foreignFile());
    const one = mergeShortcuts(foreignFile(), { add: [spec('A'), spec('B')] }, owner());
    const [a, b] = one.added as [number, number];
    expect(a).toBeGreaterThanOrEqual(0x80000000);
    expect(bodies(one.data).slice(0, 2)).toEqual(before);

    const two = mergeShortcuts(one.data, { update: [{ appId: b, spec: { ...spec('B'), launchOptions: '--x' } }] }, owner(a, b));
    const entryB = entriesOf(parseShortcuts(two.data))[3]!;
    expect(findKey(entryB.value, 'launchoptions')).toMatchObject({ value: raw('--x') });
    expect(findKey(entryB.value, 'appname')).toMatchObject({ value: raw('B') });

    const three = mergeShortcuts(two.data, { remove: [a] }, owner(a, b));
    const left = entriesOf(parseShortcuts(three.data));
    expect(left.map((e) => e.key.toString())).toEqual(['0', '1', '2']);
    expect(appIdOf(left[2]!)).toBe(b);
    expect(mergeShortcuts(three.data, { remove: [b] }, owner(b)).data).toEqual(foreignFile());
  });

  it('gives identical shortcuts different ids', () => {
    const { added } = mergeShortcuts(EMPTY_SHORTCUTS, { add: [spec('A'), spec('A')] }, owner());
    expect(new Set(added).size).toBe(2);
  });

  it('needs both the ledger and the shim path to claim an entry', () => {
    const foreignId = 0x80000000;
    expect(() => mergeShortcuts(foreignFile(), { remove: [foreignId] }, owner(foreignId))).toThrow(/not created by/);
    const { data, added } = mergeShortcuts(EMPTY_SHORTCUTS, { add: [spec('A')] }, owner());
    expect(() => mergeShortcuts(data, { remove: added }, owner())).toThrow(/not created by/);
    // A path that escapes the shims folder is never ours, so the merge refuses to create it.
    expect(() => mergeShortcuts(EMPTY_SHORTCUTS, { add: [{ ...spec('A'), exe: `${shimsDir}/../evil` }] }, owner())).toThrow(/nothing was written/);
  });

  it('recognises a shortcut Steam created from our .desktop file', () => {
    // Shape observed on SteamOS 3.9: exe is the unpacked program, ShortcutPath is the shim.
    const text = (key: string, value: string): VdfNode => ({ type: 'string', key: raw(key), value: raw(value) });
    const file = (shim: string) => serializeBinary([{ type: 'map', key: raw('shortcuts'), value: [{ type: 'map', key: raw('0'), value: [
      { type: 'uint32', key: raw('appid'), value: 2600310863 }, text('exe', '"/home/u/Applications/EveryLauncher.AppImage"'),
      text('ShortcutPath', shim), text('LaunchOptions', '"--run" "epic:x"'),
    ] }] }]);
    const ours = file(`${shimsDir}/epic-x.desktop`);
    expect(mergeShortcuts(ours, { remove: [2600310863] }, owner(2600310863)).data).toEqual(EMPTY_SHORTCUTS);
    expect(() => mergeShortcuts(ours, { remove: [2600310863] }, owner())).toThrow(/not created by/);
    expect(() => mergeShortcuts(file('/other/x.desktop'), { remove: [2600310863] }, owner(2600310863))).toThrow(/not created by/);
  });

  it('rejects damaged files', () => {
    expect(() => mergeShortcuts(foreignFile().subarray(0, 40), {}, owner())).toThrow(/could not be read/);
    expect(() => mergeShortcuts(raw('\x08'), {}, owner())).toThrow(/shortcut list/);
  });
});

describe('writeShortcuts', () => {
  let dir: string;
  let options: WriteOptions;
  const add = (current: Buffer) => mergeShortcuts(current, { add: [spec('A')] }, owner()).data;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'el-shortcuts-'));
    options = { file: join(dir, 'shortcuts.vdf'), backupDir: join(dir, 'backups'), isSteamRunning: async () => false, mutate: add };
    await writeFile(options.file, foreignFile());
  });
  afterEach(() => rm(dir, { recursive: true }));
  const untouched = async () => {
    expect(await readFile(options.file)).toEqual(foreignFile());
    expect((await readdir(dir)).sort()).toEqual(['backups', 'shortcuts.vdf']);
    expect(await readdir(options.backupDir)).not.toContain('.lock');
  };

  it('backs up, keeps the mode and cleans up', async () => {
    await chmod(options.file, 0o755);
    const { backup } = await writeShortcuts(options);
    expect(await readFile(backup!)).toEqual(foreignFile());
    expect(await readFile(options.file)).toEqual(add(foreignFile()));
    expect((await stat(options.file)).mode & 0o777).toBe(0o755);
    expect((await readdir(dir)).sort()).toEqual(['backups', 'shortcuts.vdf']);
  });

  it('creates a missing file', async () => {
    await rm(options.file);
    expect(await writeShortcuts(options)).toEqual({ changed: true, backup: null });
    expect(await readFile(options.file)).toEqual(add(EMPTY_SHORTCUTS));
  });

  it('writes nothing when the content is unchanged', async () => {
    expect(await writeShortcuts({ ...options, mutate: (c) => c })).toEqual({ changed: false, backup: null });
    await untouched();
  });

  it('refuses while Steam runs, starts midway, or cannot be checked', async () => {
    await expect(writeShortcuts({ ...options, isSteamRunning: async () => true })).rejects.toMatchObject({ code: 'steam-running' });
    let checks = 0;
    await expect(writeShortcuts({ ...options, isSteamRunning: async () => ++checks > 1 })).rejects.toMatchObject({ code: 'steam-running' });
    expect(checks).toBe(2);
    await expect(writeShortcuts({ ...options, isSteamRunning: () => Promise.reject(new Error('proc')) })).rejects.toThrow('proc');
    await untouched();
  });

  it('refuses when the file changes or appears midway', async () => {
    const other = mergeShortcuts(foreignFile(), { add: [spec('Other')] }, owner()).data;
    const beforeCommit = () => writeFile(options.file, other);
    await expect(writeShortcuts({ ...options, beforeCommit })).rejects.toMatchObject({ code: 'conflict' });
    expect(await readFile(options.file)).toEqual(other);
    await rm(options.file);
    await expect(writeShortcuts({ ...options, beforeCommit })).rejects.toMatchObject({ code: 'conflict' });
    expect(await readFile(options.file)).toEqual(other);
  });

  it('refuses a damaged file or a symlink', async () => {
    await writeFile(options.file, 'junk');
    await expect(writeShortcuts(options)).rejects.toMatchObject({ code: 'bad-file' });
    expect(await readFile(options.file, 'utf8')).toBe('junk');
    await rm(options.file);
    await symlink('/dev/null', options.file);
    await expect(writeShortcuts(options)).rejects.toMatchObject({ code: 'bad-file' });
  });

  it('respects a live lock and recovers a dead one', async () => {
    await writeShortcuts({ ...options, mutate: (c) => c });
    const lock = join(options.backupDir, '.lock');
    await writeFile(lock, String(process.pid));
    await expect(writeShortcuts(options)).rejects.toMatchObject({ code: 'conflict' });
    await writeFile(lock, '4194999'); // above the kernel's pid limit
    expect((await writeShortcuts(options)).changed).toBe(true);
  });

  it('keeps the ten newest backups and ignores other files', async () => {
    await writeShortcuts({ ...options, mutate: (c) => c });
    await writeFile(join(options.backupDir, 'mine.txt'), '');
    for (let i = 0; i < 12; i++) {
      await writeShortcuts({
        ...options,
        now: () => new Date(Date.UTC(2026, 0, 1, 0, 0, i)),
        mutate: (c) => mergeShortcuts(c, { add: [spec(`G${i}`)] }, owner()).data,
      });
    }
    const names = (await readdir(options.backupDir)).sort();
    expect(names).toHaveLength(11);
    expect(names).toContain('mine.txt');
    expect(names[1]).toBe('shortcuts.20260101T000002000Z.vdf');
  });

  it('keeps ledger records per account and refuses a damaged ledger', async () => {
    const file = join(dir, 'ledger.json');
    const ledger = new Ledger(file);
    const game = { store: 'epic' as const, id: 'x' };
    await ledger.record({ accountId: 1, appId: 5, game });
    await ledger.record({ accountId: 2, appId: 5, game });
    await ledger.forget(1, 5);
    expect(await ledger.read(1)).toEqual([]);
    expect(await ledger.read(2)).toHaveLength(1);
    await writeFile(file, '{');
    await expect(ledger.read(2)).rejects.toMatchObject({ code: 'bad-file' });
    await expect(ledger.record({ accountId: 1, appId: 1, game })).rejects.toMatchObject({ code: 'bad-file' });
    expect(await readFile(file, 'utf8')).toBe('{');
  });
});
