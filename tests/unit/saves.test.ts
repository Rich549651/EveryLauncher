import { mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { Proton } from '../../src/main/runtime/proton';
import { run } from '../../src/main/runtime/spawn';
import { scan } from '../../src/main/saves/files';
import { SaveSync } from '../../src/main/saves/sync';
import type { JobContext } from '../../src/main/stores/adapter';
import { createEpicStore } from '../../src/main/stores/epic';
import { Legendary } from '../../src/main/stores/epic/legendary';
import { saveFilter, saveFolder, versionName, versionTime } from '../../src/main/stores/epic/saves';

process.env['FAKE_STEP'] = '0';
const ref = { store: 'epic' as const, id: 'abc' };
const ctx: JobContext = { signal: new AbortController().signal, progress: () => {}, log: () => {} };
let dir: string;
let sync: SaveSync;
const at = (...parts: string[]) => join(dir, ...parts);
const local = (name = '') => at('prefixes/epic/abc/drive_c/users/steamuser/AppData/LocalLow/Apple/test', name);
const cloud = (...parts: string[]) => at('epic/cloud/abc', ...parts);
const flag = (name: string, on = true) => (on ? writeFile(at('epic', name), '') : rm(at('epic', name)));
const saved = () => readFile(local('slot1.sav'), 'utf8');
const versions = async () => (await readdir(cloud()).catch((): string[] => [])).sort();
const newest = async () => readFile(cloud((await versions()).at(-1)!, 'slot1.sav'), 'utf8');
const backups = async () => {
  // Copies made after playing have tests of their own.
  const names = (await readdir(at('saves/epic/abc/backups')).catch((): string[] => [])).filter((name) => !name.endsWith('played'));
  return Promise.all(names.sort().map(async (n) => [n.split('-').at(-1), await readFile(at('saves/epic/abc/backups', n, 'slot1.sav'), 'utf8')]));
};
async function write(path: string, text: string) {
  await mkdir(join(path, '..'), { recursive: true });
  await writeFile(path, text);
}
/** What another device would leave in the cloud. */
const elsewhere = (text: string, name = '2030.01.01-00.00.00') => write(cloud(name, 'slot1.sav'), text);

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'el-saves-'));
  sync = new SaveSync(at('saves'));
});
afterEach(() => rm(dir, { recursive: true }));

async function setup() {
  const legendary = new Legendary(at('epic'), async () => resolve('tests/fixtures/fake-legendary.py'), run);
  const proton = new Proton({ steamRoot: at('steam'), prefixes: at('prefixes'), logs: at('logs') }, async () => resolve('tests/fixtures/fake-umu.py'), run);
  const store = createEpicStore({ legendary, proton, partialsFile: at('partials.json'), cacheFile: at('cache.json'), login: { open: async () => 'a'.repeat(32), cancel: () => {} } });
  await store.auth.complete({});
  await store.getLibrary({ refresh: true });
  expect(await store.saves!(ref)).toBeNull(); // not installed
  await store.install(ref, { directory: at('games') }, ctx);
  expect((await store.getLibrary({ refresh: false }))[1]).toMatchObject({ cloudSaves: 'on' });
  return { store, source: (await store.saves!(ref))! };
}

it('uploads after playing, and downloads what changed elsewhere after a backup', async () => {
  const { source } = await setup();
  await sync.beforePlay(ref, source, undefined, ctx);
  expect(await sync.isPending(ref)).toBe(true);
  await write(local('slot1.sav'), 'one');
  await write(local('Logs/x.txt'), 'noise');
  await sync.sync(ref, source, undefined, ctx);
  expect(await sync.isPending(ref)).toBe(false);
  expect(await newest()).toBe('one');
  expect(await readdir(cloud((await versions())[0]!))).toEqual(['slot1.sav']); // no logs

  await sync.sync(ref, source, undefined, ctx);
  expect(await versions()).toHaveLength(1); // nothing new

  await elsewhere('two');
  await sync.beforePlay(ref, source, undefined, ctx);
  expect(await saved()).toBe('two');
  expect(await readFile(local('Logs/x.txt'), 'utf8')).toBe('noise');
  expect(await backups()).toEqual([['device', 'one']]);

  await write(local('slot1.sav'), 'three');
  await sync.sync(ref, source, undefined, ctx);
  expect(await newest()).toBe('three'); // even though the other device's clock is ahead
});

it('downloads into a new prefix', async () => {
  const { source } = await setup();
  await elsewhere('cloud', '2020.01.01-00.00.00');
  await sync.beforePlay(ref, source, undefined, ctx);
  expect(await saved()).toBe('cloud');
  expect(await readdir(at('prefixes/epic/abc'))).toContain('user.reg');
});

it('asks when both changed, and keeps the other one as a backup', async () => {
  const { source } = await setup();
  await write(local('slot1.sav'), 'mine');
  await elsewhere('theirs', '2020.01.01-00.00.00');
  const question = { problem: 'conflict', device: expect.any(Number), cloud: Date.UTC(2020, 0, 1) };
  await expect(sync.beforePlay(ref, source, undefined, ctx)).rejects.toMatchObject({ question });
  expect(await saved()).toBe('mine');
  expect(await versions()).toHaveLength(1);

  await sync.beforePlay(ref, source, 'skip', ctx);
  await expect(sync.sync(ref, source, undefined, ctx)).rejects.toMatchObject({ question });
  await sync.sync(ref, source, 'device', ctx);
  expect([await saved(), await newest()]).toEqual(['mine', 'mine']);
  expect(await backups()).toEqual([['cloud', 'theirs']]);

  await write(local('slot1.sav'), 'mine 2');
  await elsewhere('theirs 2');
  await sync.sync(ref, source, 'cloud', ctx);
  expect(await saved()).toBe('theirs 2');
  expect(await backups()).toEqual([['cloud', 'theirs'], ['device', 'mine 2']]);
});

it('does not ask when both are the same, or when only the list of versions changed', async () => {
  const { source } = await setup();
  await write(local('slot1.sav'), 'same');
  await elsewhere('same');
  await sync.sync(ref, source, undefined, ctx);
  await write(local('slot1.sav'), 'newer');
  await elsewhere('same', '2030.01.02-00.00.00');
  await sync.sync(ref, source, undefined, ctx);
  expect(await newest()).toBe('newer');
});

it('plays offline and syncs later', async () => {
  const { source } = await setup();
  await flag('offline');
  await sync.beforePlay(ref, source, undefined, ctx);
  await write(local('slot1.sav'), 'offline');
  await expect(sync.sync(ref, source, undefined, ctx)).rejects.toMatchObject({ code: 'unavailable' });
  const [game] = await sync.mark([{ ref, title: 'x', installed: true, cloudSaves: 'on' }]);
  expect(game!.cloudSaves).toBe('waiting');
  await flag('offline', false);
  await sync.sync(ref, source, undefined, ctx);
  expect(await newest()).toBe('offline');
});

it('notices an upload that did not arrive intact', async () => {
  const { source } = await setup();
  await sync.beforePlay(ref, source, undefined, ctx);
  await write(local('slot1.sav'), 'precious');
  await flag('lossy');
  await expect(sync.sync(ref, source, undefined, ctx)).rejects.toThrow('could not be confirmed');
  expect([await saved(), await sync.isPending(ref)]).toEqual(['precious', true]);
});

it('leaves the local save alone when a download fails', async () => {
  const { source } = await setup();
  await write(local('slot1.sav'), 'one');
  await sync.sync(ref, source, undefined, ctx);
  await elsewhere('two');
  await flag('bad-download');
  await expect(sync.beforePlay(ref, source, undefined, ctx)).rejects.toMatchObject({ question: { problem: 'download', device: expect.any(Number) } });
  expect(await saved()).toBe('one');
});

it('finishes replacing the files after being stopped halfway', async () => {
  const { source } = await setup();
  await write(local('slot1.sav'), 'one');
  await sync.sync(ref, source, undefined, ctx);
  await elsewhere('two');
  let calls = 0;
  const stopped = { ...source, folders: async () => { if (++calls === 2) throw new Error('killed'); return source.folders(); } };
  await expect(sync.sync(ref, stopped, undefined, ctx)).rejects.toThrow('killed');
  await rm(local('slot1.sav')); // as if it had been deleted already
  await sync.beforePlay(ref, source, 'skip', ctx);
  expect(await saved()).toBe('two');
  await sync.sync(ref, source, undefined, ctx);
  expect(await versions()).toHaveLength(2);
});

it("does not put one account's save into another's cloud without asking", async () => {
  const { source } = await setup();
  await write(local('slot1.sav'), 'one');
  await sync.sync(ref, source, undefined, ctx);
  await rm(cloud(), { recursive: true });
  const other = { ...source, account: 'other' };
  await expect(sync.sync(ref, other, undefined, ctx)).rejects.toMatchObject({ question: { problem: 'conflict' } });
  expect(await versions()).toEqual([]);
  await sync.sync(ref, other, 'device', ctx);
  expect(await newest()).toBe('one');
});

it('refuses to uninstall a game that would take an unsynced save with it', async () => {
  const { source } = await setup();
  await write(local('slot1.sav'), 'one');
  await flag('offline');
  await sync.beforeUninstall(ref, source, ctx); // kept in the prefix
  await expect(sync.beforeUninstall(ref, { ...source, removedWithGame: true }, ctx)).rejects.toMatchObject({ code: 'unavailable' });
});

it('does not replace the cloud save with files that came with a new install', async () => {
  const { source } = await setup();
  const inside = { ...source, removedWithGame: true };
  await write(local('slot1.sav'), 'progress');
  await sync.sync(ref, inside, undefined, ctx);
  await write(local('slot1.sav'), 'starter'); // uninstalled, then installed again
  await sync.afterInstall(ref, inside);
  await sync.beforePlay(ref, inside, undefined, ctx);
  expect([await saved(), await newest()]).toEqual(['progress', 'progress']);

  // Played offline before the cloud save could be fetched: now it is progress.
  await write(local('slot1.sav'), 'starter');
  await sync.afterInstall(ref, inside);
  await write(local('slot1.sav'), 'new progress');
  await expect(sync.sync(ref, inside, undefined, ctx)).rejects.toMatchObject({ question: { problem: 'conflict' } });
});

it('does not upload files that came with the game, and keeps saves through an update', async () => {
  const { source } = await setup();
  const inside = { ...source, removedWithGame: true };
  await write(local('slot1.sav'), 'starter');
  await sync.afterInstall(ref, inside);
  for (let i = 0; i < 2; i++) await sync.sync(ref, inside, undefined, ctx);
  expect(await versions()).toEqual([]);
  await write(local('slot1.sav'), 'progress');
  await sync.sync(ref, inside, undefined, ctx);
  expect(await newest()).toBe('progress');
  const update = async () => {
    await write(local('slot1.sav'), 'starter');
    throw new Error('interrupted');
  };
  await expect(sync.duringUpdate(ref, inside, update)).rejects.toThrow('interrupted');
  expect(await saved()).toBe('progress');
});

it('does not sync while the game runs', async () => {
  const { source } = await setup();
  await source.exclusive(async () => {
    await expect(sync.sync(ref, source, undefined, ctx)).rejects.toMatchObject({ code: 'conflict' });
  });
});

it('goes back to an earlier save, here and in the cloud', async () => {
  const { source } = await setup();
  const list = async () => {
    const found = await sync.backups(ref, source);
    return Promise.all(found.map(async ({ id, origin, current }) => [await readFile(at('saves/epic/abc/backups', id, 'slot1.sav'), 'utf8'), origin, current]));
  };
  const idOf = async (text: string) => (await sync.backups(ref, source))[(await list()).findIndex(([content]) => content === text)]!.id;
  expect(await list()).toEqual([]);
  for (const text of ['one', 'two', 'three']) {
    await write(local('slot1.sav'), text);
    for (let i = 0; i < 2; i++) await sync.sync(ref, source, undefined, ctx);
  }
  expect(await list()).toEqual([['three', 'played', true], ['two', 'played', false], ['one', 'played', false]]);

  await sync.restore(ref, source, await idOf('one'), ctx);
  expect([await saved(), await newest(), await sync.isPending(ref)]).toEqual(['one', 'one', false]);
  expect(await list()).toEqual([['three', 'device', false], ['two', 'played', false], ['one', 'played', true]]);
  await sync.sync(ref, source, undefined, ctx);
  expect(await saved()).toBe('one'); // the cloud does not bring the other one back

  // Offline, and stopped halfway.
  await flag('offline');
  const id = await idOf('three');
  let calls = 0;
  const stopped = { ...source, folders: async () => { if (++calls === 2) throw new Error('killed'); return source.folders(); } };
  await expect(sync.restore(ref, stopped, id, ctx)).rejects.toThrow('killed');
  await sync.beforePlay(ref, source, 'skip', ctx);
  expect([await saved(), await newest(), await sync.isPending(ref)]).toEqual(['three', 'one', true]);
  await sync.restore(ref, source, id, ctx); // nothing left to replace
  await flag('offline', false);
  await sync.sync(ref, source, undefined, ctx);
  expect(await newest()).toBe('three');

  await expect(sync.restore(ref, source, '../../x', ctx)).rejects.toMatchObject({ code: 'not-found' });
  const elsewhereNow = { ...source, folders: async () => ({ moved: local() }) };
  await expect(sync.restore(ref, elsewhereNow, id, ctx)).rejects.toThrow('does not fit');
  expect(await saved()).toBe('three');
}, 20_000);

it('copies a save that came from the cloud before it is played with', async () => {
  const { source } = await setup();
  await elsewhere('from another device', '2020.01.01-00.00.00');
  await sync.beforePlay(ref, source, undefined, ctx);
  await write(local('slot1.sav'), 'ruined');
  await sync.sync(ref, source, undefined, ctx);
  const old = (await sync.backups(ref, source)).find(({ current }) => !current)!;
  expect(old).toMatchObject({ origin: 'played' });
  await sync.restore(ref, source, old.id, ctx);
  expect([await saved(), await newest()]).toEqual(['from another device', 'from another device']);
});

it('asks when the cloud changed before an earlier save was restored', async () => {
  const { source } = await setup();
  for (const text of ['one', 'two']) {
    await write(local('slot1.sav'), text);
    await sync.sync(ref, source, undefined, ctx);
  }
  await elsewhere('theirs');
  const old = (await sync.backups(ref, source)).find(({ current }) => !current)!;
  await expect(sync.restore(ref, source, old.id, ctx)).rejects.toMatchObject({ question: { problem: 'conflict' } });
  expect([await saved(), await newest()]).toEqual(['one', 'theirs']);
});

it('keeps five copies of each kind, and none for a failed copy', async () => {
  const { source } = await setup();
  await write(local('slot1.sav'), 'first');
  await sync.sync(ref, source, undefined, ctx);
  await elsewhere('theirs');
  await sync.sync(ref, source, undefined, ctx); // replaces it
  for (let i = 0; i < 7; i++) {
    await write(local('slot1.sav'), `n${i}`);
    await sync.sync(ref, source, undefined, ctx);
  }
  const names = await readdir(at('saves/epic/abc/backups'));
  expect(names.filter((name) => name.endsWith('-played'))).toHaveLength(5);
  expect(names.filter((name) => name.endsWith('-device'))).toHaveLength(1);
  await mkdir(at('saves/epic/abc/backups/unknown'));
  expect(await sync.backups(ref, source)).toHaveLength(6);
});

it("finds Epic's save folders, and refuses unsafe ones", async () => {
  const [home, install] = [at('home'), at('game')];
  await mkdir(join(home, 'AppData/LocalLow/ZAUM Studio'), { recursive: true });
  const find = (template: string) => saveFolder(template, { home, install, account: 'me' });
  expect(await find('{appdata}/../locallow/zaum studio/Disco/')).toBe(join(home, 'AppData/LocalLow/ZAUM Studio/Disco/').replace(/\/$/, ''));
  expect(await find('{AppData}/../Roaming/IO/{EpicId}/H3/')).toBe(join(home, 'AppData/Roaming/IO/me/H3'));
  expect(await find('{UserSavedGames}/The Outer Worlds')).toBe(join(home, 'Saved Games/The Outer Worlds'));
  expect(await find('{InstallDir}/sr5/saves/')).toBe(join(install, 'sr5/saves'));
  for (const bad of ['{UserDir}/', '{AppData}', '{AppData}/..', '{InstallDir}', '{UserDir}/../../../../x', '/etc/x', '{Other}/x', '%APPDATA%/x']) expect(await find(bad), bad).toBeNull();
});

it("follows Epic's rules for which files count", () => {
  const farming = saveFilter({ folder: 'x', include: 'extraContent.xml, inputBinding.xml, savegame*' });
  expect(['inputBinding.xml', 'savegame1/a/b.xml', 'log.txt'].map(farming)).toEqual([true, true, false]);
  const ghost = saveFilter({ folder: 'x', exclude: 'Config/CrashReportClient/,Logs/' });
  expect(['Logs/a', 'Config/x.ini', 'config/crashreportclient/a'].map(ghost)).toEqual([false, true, false]);
  expect(saveFilter({ folder: 'x' })('any')).toBe(true);
});

it('compares files by content, and names versions by time', async () => {
  await write(at('a/s/1'), 'x');
  await write(at('b/s/1'), 'x');
  await utimes(at('a/s/1'), 1, 1);
  expect((await scan(at('a'))).print).toBe((await scan(at('b'))).print);
  await write(at('b/s/1'), 'y');
  expect((await scan(at('a'))).print).not.toBe((await scan(at('b'))).print);
  expect((await scan(at('none'))).files).toEqual([]);
  expect(versionName(versionTime('2024.01.12-13.32.22'))).toBe('2024.01.12-13.32.22');
});
