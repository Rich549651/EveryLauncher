import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Proton } from '../../src/main/runtime/proton';
import { run } from '../../src/main/runtime/spawn';
import { SaveSync } from '../../src/main/saves/sync';
import type { JobContext } from '../../src/main/stores/adapter';
import { createGogStore, gogFolders } from '../../src/main/stores/gog';
import { GogApi, GOG_ENDPOINTS, type GogEndpoints } from '../../src/main/stores/gog/api';
import { Gogdl } from '../../src/main/stores/gog/gogdl';
import { setUpGame } from '../../src/main/stores/gog/setup';
import { readProgram, splitArguments } from '../../src/main/stores/gog/program';
import { FakeGog, GOG_CODE } from '../fixtures/gog-server';

vi.mock('electron', () => ({}));
const { GOG_LOGIN } = await import('../../src/main/stores/login');

process.env['FAKE_STEP'] = '0.02';
const ref = { store: 'gog' as const, id: '7' };
const ctx: JobContext = { signal: new AbortController().signal, progress: () => {}, log: () => {} };
let dir: string;
let gog: FakeGog;
let server: Server;
const at = (...parts: string[]) => join(dir, ...parts);
const flag = (name: string, on = true) => (on ? writeFile(at('gog', name), '') : rm(at('gog', name)));
const commands = async () => (await readFile(at('gog/commands'), 'utf8')).trim().split('\n');
async function write(path: string, text: string) {
  await mkdir(join(path, '..'), { recursive: true });
  await writeFile(path, text);
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'el-gog-'));
  gog = new FakeGog();
  server = createServer((request, response) => void gog.handle(request, response));
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
});
afterEach(async () => {
  server.closeAllConnections();
  server.close();
  await rm(dir, { recursive: true });
});

const build = (code: string | null = GOG_CODE) => {
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/gog`;
  const api = new GogApi(Object.fromEntries(Object.keys(GOG_ENDPOINTS).map((name) => [name, `${base}/${name}`])) as GogEndpoints);
  const proton = new Proton({ steamRoot: at('steam'), prefixes: at('prefixes'), logs: at('logs') }, async () => resolve('tests/fixtures/fake-umu.py'), run);
  const gogdl = new Gogdl(at('gog'), at('installed.json'), api, proton, async () => resolve('tests/fixtures/fake-gogdl.py'), run);
  return createGogStore({ gogdl, api, proton, cacheFile: at('cache.json'), partialsFile: at('partials.json'), artworkFile: at('artwork.json'), login: { open: async () => code, cancel: () => {} } });
};
async function signedIn() {
  const store = build();
  expect(await store.auth.complete({})).toEqual({ state: 'ready' });
  await store.getLibrary({ refresh: true });
  return store;
}
const game = async (store: ReturnType<typeof build>) => (await store.getLibrary({ refresh: false })).find((g) => g.ref.id === '7');

it('signs in, lists Windows games from every page, and signs out', async () => {
  const store = await signedIn();
  expect((await stat(at('gog'))).mode & 0o777).toBe(0o700);
  expect(await store.getLibrary({ refresh: false })).toEqual([
    { ref, title: 'Gog Test', installed: false, cover: true },
    { ref: { store: 'gog', id: '9' }, title: 'Old Test', installed: false, cover: true },
  ]);
  expect(await readFile(at('cache.json'), 'utf8')).not.toContain('main');
  expect((await store.artwork!(ref)).tall).toMatch(/cover\.jpg$/);
  await expect.poll(() => readFile(at('artwork.json'), 'utf8').catch(() => '')).toContain('cover.jpg');
  await store.auth.signOut();
  expect(await store.getStatus()).toEqual({ state: 'signed-out' });
});

it('reports a rejected code, being offline and an expired sign-in', async () => {
  await expect(build('d'.repeat(40)).auth.complete({})).rejects.toThrow('GOG did not accept');
  const store = await signedIn();
  await flag('offline');
  expect(await store.getLibrary({ refresh: true })).toHaveLength(2);
  await rm(at('cache.json'));
  await expect(store.getLibrary({ refresh: true })).rejects.toThrow('could not be reached');
  await flag('offline', false);
  await flag('revoked');
  await expect(store.getLibrary({ refresh: true })).rejects.toThrow('expired');
});

it('installs, plays and uninstalls', async () => {
  const store = await signedIn();
  expect(await store.installInfo!(ref)).toEqual({ downloadBytes: 2 * 1024 ** 2, installBytes: 3 * 1024 ** 2 });
  const seen: number[] = [];
  await store.install(ref, { directory: at('games') }, { ...ctx, progress: (p) => seen.push(p) });
  expect([seen[0], seen.at(-1)]).toEqual([0, 1]);
  expect(await commands()).toEqual(['update 100 en-US']);
  expect(await game(store)).toEqual({ ref, title: 'Gog Test', installed: true, cover: true, cloudSaves: 'on', sizeBytes: 3 * 1024 ** 2 });

  const path = at('games/GOG/Gog Test');
  expect(await readdir(path)).toContain('my file.conf'); // put there by GOG's setup
  const playing = store.launch(ref, ctx);
  const launched = async () => JSON.parse(await readFile(join(path, 'Bin/launched.json'), 'utf8').catch(() => 'null')) as { args: string[]; env: Record<string, string> } | null;
  await expect.poll(launched, { timeout: 5000 }).not.toBeNull();
  const { args, env } = (await launched())!;
  expect(args).toEqual([join(path, 'Bin/Game.exe'), '-conf', '..\\my file.conf', '-x']);
  expect(env).toMatchObject({ STORE: 'gog', WINEPREFIX: at('prefixes/gog/7'), STEAM_COMPAT_INSTALL_PATH: path });
  await writeFile(join(path, 'Bin/quit'), '');
  expect(await playing).toEqual({ exitCode: 0 });

  await store.uninstall(ref, ctx);
  expect(await readdir(at('games/GOG'))).toEqual([]);
  expect((await game(store))!.installed).toBe(false);
  // gogdl must not think it is still there.
  await store.install(ref, { directory: at('games') }, ctx);
  expect(await readdir(path)).toContain('goggame-7.info');
});

it('cancels, resumes in place, and deletes only what it created', async () => {
  const store = await signedIn();
  const abort = new AbortController();
  await expect(store.install(ref, { directory: at('games') }, { ...ctx, signal: abort.signal, progress: (p) => p > 0.2 && abort.abort() })).rejects.toThrow();
  expect(await game(store)).toMatchObject({ installed: false, partial: true });
  expect(await readdir(at('games/GOG/Gog Test'))).toEqual(['.gogdl-resume']);
  await store.install(ref, {}, ctx);
  expect(await game(store)).toMatchObject({ installed: true });
  await store.uninstall(ref, ctx);
  await write(at('games/GOG/Gog Test/mine.txt'), 'x');
  await flag('crash');
  await expect(store.install(ref, { directory: at('games') }, ctx)).rejects.toThrow('did not finish');
  await store.discard!(ref);
  expect(await readdir(at('games/GOG'))).toEqual(['Gog Test']);
  expect(await readdir(at('games/GOG/Gog Test'))).toEqual(['mine.txt']);
});

it('finds updates, and checks every file after an interrupted one', async () => {
  const store = await signedIn();
  await store.install(ref, { directory: at('games') }, ctx);
  gog.latest = '101';
  await store.getLibrary({ refresh: true });
  expect(await game(store)).toMatchObject({ update: 'available' });
  await flag('crash');
  await expect(store.update!(ref, ctx)).rejects.toThrow('did not finish');
  expect(await game(store)).toMatchObject({ update: 'unfinished' });
  await expect(store.launch(ref, ctx)).rejects.toThrow('not finished');
  await flag('crash', false);
  await store.update!(ref, ctx);
  expect((await game(store))!.update).toBeUndefined();
  expect(await commands()).toEqual(['update 100 en-US', 'update 101 en-US', 'update 101 en-US', 'repair 101 en-US']);
});

it('explains a full drive and a game without downloads', async () => {
  const store = await signedIn();
  await flag('full');
  await expect(store.install(ref, { directory: at('games') }, ctx)).rejects.toThrow('not enough free space');
  await expect(store.install({ store: 'gog', id: '9' }, { directory: at('games') }, ctx)).rejects.toThrow('only offers this game as an installer');
});

it('does not call a game installed until its setup has worked', async () => {
  const store = await signedIn();
  await write(at('gog/redist/__redist/ISI/scriptinterpreter.exe'), '');
  await write(at('gog/redist/__redist/ISI/broken'), '');
  await expect(store.install(ref, { directory: at('games') }, ctx)).rejects.toThrow('setup for it did not finish');
  expect(await game(store)).toMatchObject({ installed: false, partial: true });
  await rm(at('gog/redist/__redist/ISI/broken'));
  await store.install(ref, {}, ctx);
  expect(await game(store)).toMatchObject({ installed: true });
});

it("runs an older game's own setup program", async () => {
  const run = vi.fn(async () => 0);
  await write(at('g/gog-support/7/setup.exe'), '');
  const manifest = { identity: null, interpreted: false, setupPrograms: ['/setup.exe', '..\\..\\evil.exe', 'missing.exe'] };
  await setUpGame({ runTool: run } as unknown as Proton, async () => '', { id: '7', path: at('g'), language: 'de-DE', version: '1', manifest }, ctx.signal);
  expect(run).toHaveBeenCalledTimes(1);
  expect(run).toHaveBeenCalledWith('gog', '7', at('g/gog-support/7/setup.exe'), expect.arrayContaining(['/Language=german', `/DIR=Z:${at('g').replace(/\//g, '\\')}`]), expect.anything());
});

it('syncs several save folders, including deleted files', async () => {
  const store = await signedIn();
  await store.install(ref, { directory: at('games') }, ctx);
  const sync = new SaveSync(at('saves'));
  const go = async () => sync.sync(ref, (await store.saves!(ref))!, undefined, ctx);
  const documents = at('prefixes/gog/7/drive_c/users/steamuser/Documents/Gog Test/Saves');
  await write(join(documents, 'slot 1/a.sav'), 'one');
  await write(join(documents, 'b.sav'), 'bee');
  await write(at('games/GOG/Gog Test/config/x.ini'), 'x');
  gog.stored.set('other/keep', { hash: 'h', body: Buffer.alloc(0), modified: '' }); // not a folder we know
  gog.stored.set('saves/gone', { hash: 'aadd86936a80ee8a369579c3926f1b3c', body: Buffer.alloc(0), modified: '' }); // marked as deleted
  expect((await store.saves!(ref))!.removedWithGame).toBe(true);
  await go();
  expect([gog.text('saves/slot 1/a.sav'), gog.text('config/x.ini')]).toEqual(['one', 'x']);

  await rm(join(documents, 'b.sav'));
  await go();
  expect([...gog.stored.keys()].sort()).toEqual(['config/x.ini', 'other/keep', 'saves/gone', 'saves/slot 1/a.sav']);

  // As if on a new device.
  await rm(at('prefixes'), { recursive: true });
  await rm(at('saves'), { recursive: true });
  await rm(at('games/GOG/Gog Test/config'), { recursive: true });
  await go();
  expect(await readFile(join(documents, 'slot 1/a.sav'), 'utf8')).toBe('one');
  expect(await readFile(at('games/GOG/Gog Test/config/x.ini'), 'utf8')).toBe('x');

  await write(join(documents, 'slot 1/a.sav'), 'two');
  gog.rejectUploads = true;
  await expect(go()).rejects.toMatchObject({ code: 'unavailable' });
  expect(await readFile(join(documents, 'slot 1/a.sav'), 'utf8')).toBe('two');
  gog.rejectUploads = false;
  await go();
  expect(gog.text('saves/slot 1/a.sav')).toBe('two');
});

it('refuses save names that point outside their folder', async () => {
  const store = await signedIn();
  await store.install(ref, { directory: at('games') }, ctx);
  gog.stored.set('saves/../../../evil', { hash: 'h', body: Buffer.alloc(0), modified: '' });
  const source = (await store.saves!(ref))!;
  await expect(source.download(at('transfer'), ctx.signal)).rejects.toThrow('unsafe');
});

it('reads how to start a game, and refuses paths outside it', async () => {
  await expect(readProgram('7', at('none'))).rejects.toThrow('does not say how');
  await write(at('g/goggame-7.info'), JSON.stringify({ playTasks: [{ path: '..\\..\\bin\\sh', isPrimary: true }] }));
  await expect(readProgram('7', at('g'))).rejects.toThrow('does not say how');
  await write(at('g/goggame-7.info'), JSON.stringify({ playTasks: [{ path: 'missing.exe' }] }));
  await expect(readProgram('7', at('g'))).rejects.toThrow('incomplete');
  expect(splitArguments('-a "b c" -d="e f" C:\\x\\ ""')).toEqual(['-a', 'b c', '-d=e f', 'C:\\x\\', '']);
});

it('understands save locations and the final sign-in page', async () => {
  const locations = [{ name: 'a', location: '<?APPLICATION_DATA_LOCAL_LOW?>\\S\\G' }, { name: 'b', location: '<?DOCUMENTS?>' }, { name: 'c', location: '<?INSTALL?>/../x' }];
  expect(await gogFolders({ locations }, { home: at('h'), install: at('g/x') })).toEqual({ a: at('h/AppData/LocalLow/S/G') });
  expect(GOG_LOGIN.read(new URL(`https://embed.gog.com/on_login_success?origin=client&code=${GOG_CODE}`), '')).toBe(GOG_CODE);
  expect(GOG_LOGIN.read(new URL('https://embed.gog.com/on_login_success?error=1'), '')).toBeNull();
});
