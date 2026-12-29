import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfigStore } from '../../src/main/config/store';
import { acquireLock } from '../../src/main/runtime/lock';
import { appIdOf, EMPTY_SHORTCUTS, entriesOf, mergeShortcuts, parseShortcuts } from '../../src/main/steam/shortcuts/merge';
import type { Runner } from '../../src/main/runtime/spawn';
import { arrangeCleanup } from '../../src/main/steam/cleanup-unit';
import { Ledger } from '../../src/main/steam/shortcuts/ledger';
import { SteamService } from '../../src/main/steam/shortcuts/service';
import { parseRunArgument } from '../../src/main/steam/shortcuts/shim';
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

describe('adding to Steam', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'el-add-'));
    for (const id of [1, 2]) await mkdir(join(dir, `userdata/${id}/config`), { recursive: true });
    await mkdir(join(dir, 'config'));
    await writeFile(join(dir, 'config/loginusers.vdf'), '"users"{"76561197960265729"{"timestamp" "9"} "76561197960265730"{"timestamp" "5"}}');
    await writeFile(file(1), foreignFile());
  });
  afterEach(() => rm(dir, { recursive: true }));
  const file = (id: number) => join(dir, `userdata/${id}/config/shortcuts.vdf`);
  const game = { ref: { store: 'epic' as const, id: 'x' }, title: 'Game\nX', installed: true };
  const launcher = '/apps/EveryLauncher.AppImage';
  const text = (key: string, value: string): VdfNode => ({ type: 'string', key: raw(key), value: raw(value) });

  /** Adds an entry the way Steam does: its own id, and the .desktop file unpacked. */
  const steamAdds = async (shim: string, account = 1, appId = 3000000000) => {
    const exec = /^Exec=("[^"]*") (.*)$/m.exec(await readFile(shim, 'utf8'))!;
    const root = parseShortcuts(await readFile(file(account)).catch(() => EMPTY_SHORTCUTS));
    entriesOf(root).push({ type: 'map', key: raw('2'), value: [{ type: 'uint32', key: raw('appid'), value: appId }, text('exe', exec[1]!), text('ShortcutPath', shim), text('LaunchOptions', exec[2]!)] });
    await writeFile(file(account), serializeBinary(root));
  };
  const service = (running: boolean, onHelper: (shim: string) => unknown = () => {}, onRemoved?: (accountId: number, appId: number) => Promise<void>) => {
    const exec = vi.fn(async (_helper: string, [shim]: readonly string[]) => {
      await onHelper(shim!);
      return { code: 0, stdout: '' };
    });
    const ledger = new Ledger(join(dir, 'ledger.json'));
    const options = { steamRoot: dir, shims: join(dir, 'shims'), backups: join(dir, 'backups'), launcher, running: async () => running, exec, timeoutMs: 600, onRemoved };
    return { steam: new SteamService(options, new ConfigStore(join(dir, 'cfg')), ledger), ledger, exec };
  };
  const inSteam = async (steam: SteamService) => (await steam.mark([game]))[0]!.inSteam ?? false;

  it('asks a running Steam, then records the id Steam chose', async () => {
    const { steam, ledger, exec } = service(true, (shim) => void setTimeout(() => void steamAdds(shim), 100));
    expect(await inSteam(steam)).toBe(false);
    await steam.add(game);
    expect(await ledger.read(1)).toEqual([{ accountId: 1, appId: 3000000000, game: game.ref }]);
    expect(await inSteam(steam)).toBe(true);
    expect(await steam.preview([game])).toMatchObject({ total: 3, ours: 1, foreign: 2, wouldAdd: [] });
    const shim = await readFile(join(dir, 'shims/epic-x.desktop'), 'utf8');
    expect(shim).toContain(`Name=Game X\nExec="${launcher}" --run epic:x\nPath=/apps\n`);
    const [backup] = await readdir(join(dir, 'backups/1'));
    expect(await readFile(join(dir, 'backups/1', backup!))).toEqual(foreignFile());
    await steam.add(game);
    expect(exec).toHaveBeenCalledTimes(1);
  });

  it('never retries by itself, and finds a shortcut that arrived late', async () => {
    const { steam, ledger, exec } = service(true);
    await expect(steam.add(game)).rejects.toThrow('did not confirm');
    expect(exec).toHaveBeenCalledTimes(1);
    expect(await ledger.read(1)).toEqual([]);
    await steamAdds(join(dir, 'shims/epic-x.desktop'));
    await steam.add(game);
    expect(exec).toHaveBeenCalledTimes(1);
    expect(await ledger.read(1)).toHaveLength(1);
  });

  it('notices when Steam used another account', async () => {
    const { steam, ledger } = service(true, (shim) => steamAdds(shim, 2));
    await expect(steam.add(game)).rejects.toThrow('different account');
    expect(await ledger.read(2)).toHaveLength(1);
    expect(await inSteam(steam)).toBe(false);
  });

  it('edits the file itself only when Steam is closed, and can add again after removal', async () => {
    const { steam, ledger, exec } = service(false);
    await steam.add(game);
    expect(exec).not.toHaveBeenCalled();
    expect(bodies(await readFile(file(1))).slice(0, 2)).toEqual(bodies(foreignFile()));
    const entry = entriesOf(parseShortcuts(await readFile(file(1))))[2]!;
    const value = (key: string) => (findKey(entry.value, key) as { value: Buffer }).value.toString();
    expect([value('exe'), value('StartDir'), value('LaunchOptions'), value('ShortcutPath')]).toEqual([`"${launcher}"`, '"/apps"', '--run epic:x', join(dir, 'shims/epic-x.desktop')]);
    expect(await inSteam(steam)).toBe(true);
    await writeFile(file(1), foreignFile());
    expect(await inSteam(steam)).toBe(false);
    const again = service(true, (shim) => steamAdds(shim));
    await again.steam.add(game);
    expect((await ledger.read(1)).map((r) => r.appId)).toEqual([3000000000]);
  });

  it('removes a shortcut only once Steam is closed, and cleans up after it', async () => {
    const { steam, ledger } = service(true, (shim) => steamAdds(shim));
    await steam.add(game);
    const withGame = await readFile(file(1));
    expect(await steam.remove(game.ref)).toMatchObject({ removed: 0, waiting: 1 });
    expect(await readFile(file(1))).toEqual(withGame);
    expect((await steam.mark([game]))[0]).toMatchObject({ inSteam: true, leavingSteam: true });
    expect(await steam.preview([])).toMatchObject({ leftover: [], waiting: [expect.any(String)] });
    await steam.keep(game.ref);
    expect((await steam.mark([game]))[0]).not.toHaveProperty('leavingSteam');
    expect(await steam.applyRemovals()).toMatchObject({ removed: 0, waiting: 0 });

    await steam.remove(game.ref);
    const cleaned: number[][] = [];
    const closed = service(false, undefined, async (...ids) => void cleaned.push(ids)).steam;
    expect(await closed.applyRemovals()).toMatchObject({ removed: 1, waiting: 0 });
    expect(await readFile(file(1))).toEqual(foreignFile());
    expect(cleaned).toEqual([[1, 3000000000]]);
    expect(await ledger.read(1)).toEqual([]);
    expect(await readdir(join(dir, 'shims'))).toEqual([]);
    expect(await inSteam(steam)).toBe(false);
    await expect(steam.remove(game.ref)).rejects.toMatchObject({ code: 'not-found' });
  });

  it('forgets a waiting shortcut that was removed in Steam, but not a shim another account uses', async () => {
    const { steam, ledger } = service(true, (shim) => steamAdds(shim));
    await steam.add(game);
    await steamAdds(join(dir, 'shims/epic-x.desktop'), 2);
    await steam.remove(game.ref);
    await writeFile(file(1), foreignFile());
    expect(await steam.applyRemovals()).toMatchObject({ removed: 0, waiting: 0 });
    expect(await ledger.all()).toEqual([]);
    expect(await readdir(join(dir, 'shims'))).toEqual(['epic-x.desktop']);
  });

  it('cleans up after shortcuts removed in Steam, but only when its list can be read', async () => {
    const cleaned: number[][] = [];
    const { steam, ledger } = service(true, (shim) => steamAdds(shim), async (...ids) => void cleaned.push(ids));
    await steam.add(game);
    const withGame = await readFile(file(1));
    for (const content of [withGame, withGame.subarray(0, 40), Buffer.alloc(0)]) {
      await writeFile(file(1), content);
      await steam.applyRemovals();
      expect(await ledger.read(1)).toHaveLength(1);
    }
    await rm(file(1));
    await steam.applyRemovals();
    expect(await ledger.read(1)).toHaveLength(1);
    expect(cleaned).toEqual([]);

    await writeFile(file(1), foreignFile());
    await steam.applyRemovals();
    expect(cleaned).toEqual([[1, 3000000000]]);
    expect(await ledger.read(1)).toEqual([]);
    expect(await readdir(join(dir, 'shims'))).toEqual([]);
    expect(await readFile(file(1))).toEqual(foreignFile());
  });

  it('removes what is left over from games that are not installed, and nothing else', async () => {
    const { steam } = service(false);
    const other = { ...game, ref: { store: 'ea' as const, id: '7' }, title: 'Other' };
    await steam.add(game);
    await steam.add(other);
    expect(await steam.preview([game])).toMatchObject({ ours: 2, foreign: 2, leftover: ['Other'], waiting: [] });
    expect(await steam.removeLeftovers([game])).toMatchObject({ removed: 1, waiting: 0 });
    expect((await steam.mark([game, other])).map(({ inSteam: there }) => there)).toEqual([true, undefined]);
    expect(bodies(await readFile(file(1))).slice(0, 2)).toEqual(bodies(foreignFile()));
  });

  it('has the cleanup run before Steam starts, only while it is needed', async () => {
    const [units, systemUnits] = [join(dir, 'units'), join(dir, 'system')];
    const calls: string[] = [];
    const exec: Runner = async (command, args) => {
      calls.push([command, ...args].join(' '));
      return { code: 0, stdout: '' };
    };
    const program = { exe: '/home/me/app/everylauncher.bin', script: '/home/me/app/resources/app.asar/out/main/cleanup.js' };
    const arrange = (needed: boolean, changed = {}) => arrangeCleanup(needed, { program, units, systemUnits, run: exec, ...changed });
    expect(await arrange(true)).toBe(false); // not SteamOS
    await mkdir(systemUnits);
    await writeFile(join(systemUnits, 'steam-launcher.service'), '');
    expect(await arrange(true, { program: undefined })).toBe(false);
    expect(await arrange(true, { program: { ...program, exe: '/a"b' } })).toBe(false);
    expect(await arrange(false)).toBe(false);
    expect(calls).toEqual([]);

    expect([await arrange(true), await arrange(true)]).toEqual([true, true]);
    const text = await readFile(join(units, 'steam-launcher.service.wants/everylauncher-cleanup.service'), 'utf8'); // through the link
    expect(text).toContain(`ExecStart="${program.exe}" "${program.script}"\n`);
    expect(text).toContain('Before=steam-launcher.service\n');
    await writeFile(join(units, 'other.service'), '');
    expect(await arrange(false)).toBe(false);
    expect(await readdir(join(units, 'steam-launcher.service.wants'))).toEqual([]);
    expect((await readdir(units)).sort()).toEqual(['other.service', 'steam-launcher.service.wants']);
    expect(new Set(calls)).toEqual(new Set(['systemctl --user daemon-reload']));
  });

  it('reads the game from the command line strictly', () => {
    expect(parseRunArgument(['app'])).toBeNull();
    expect(parseRunArgument(['app', '--run', 'epic:a:b'])).toEqual({ store: 'epic', id: 'a:b' });
    for (const bad of [[], ['epic'], ['steam:1'], ['epic:--x'], ['epic:../x']]) expect(parseRunArgument(['app', '--run', ...bad])).toBeUndefined();
  });

  it('replaces a lock whose process id now belongs to another program', async () => {
    const lock = join(dir, 'locks/a');
    const release = await acquireLock(lock, 'busy');
    await expect(acquireLock(lock, 'busy')).rejects.toThrow('busy');
    await release();
    await writeFile(lock, `${process.pid} 1`);
    await (await acquireLock(lock, 'busy'))();
  });
});
