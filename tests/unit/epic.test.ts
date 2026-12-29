import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Proton } from '../../src/main/runtime/proton';
import { run } from '../../src/main/runtime/spawn';
import { Storage } from '../../src/main/runtime/storage';
import { ToolManager, type Tool } from '../../src/main/runtime/tools';
import { createEpicStore } from '../../src/main/stores/epic';
import { Legendary } from '../../src/main/stores/epic/legendary';

vi.mock('electron', () => ({}));
const { readCode } = await import('../../src/main/stores/login');

process.env['FAKE_STEP'] = '0.04'; // seconds per 10% of a fake download
let dir: string;
beforeEach(async () => (dir = await mkdtemp(join(tmpdir(), 'el-epic-'))));
afterEach(() => rm(dir, { recursive: true }));

const good = 'a'.repeat(32);
const epic = (code: string | null) => {
  const legendary = new Legendary(join(dir, 'epic'), async () => resolve('tests/fixtures/fake-legendary.py'), run);
  const proton = new Proton({ steamRoot: join(dir, 'steam'), prefixes: join(dir, 'prefixes'), logs: join(dir, 'logs') }, async () => resolve('tests/fixtures/fake-umu.py'), run);
  return createEpicStore({ legendary, proton, partialsFile: join(dir, 'partials.json'), cacheFile: join(dir, 'cache.json'), login: { open: async () => code, cancel: () => {} } });
};

it('signs in, lists games safely and signs out', async () => {
  const store = epic(good);
  expect(await store.getStatus()).toEqual({ state: 'signed-out' });
  expect(await store.auth.complete({})).toEqual({ state: 'ready' });
  expect((await stat(join(dir, 'epic'))).mode & 0o777).toBe(0o700);
  const games = await store.getLibrary({ refresh: false });
  expect(games.map((g) => [g.ref.id, g.title])).toEqual([['Zed1', 'Zebra Test'], ['abc', 'Apple Test']]);
  expect(await readFile(join(dir, 'cache.json'), 'utf8')).not.toContain('secret');
  await store.auth.signOut();
  expect(await store.getStatus()).toEqual({ state: 'signed-out' });
  expect(await readdir(dir)).toEqual(['epic']);
});

it('reports a rejected code although legendary exits with 0, and treats cancel as no error', async () => {
  await expect(epic('b'.repeat(32)).auth.complete({})).rejects.toMatchObject({ code: 'unavailable' });
  expect(await epic(null).auth.complete({})).toEqual({ state: 'signed-out' });
});

it('uses the saved list offline, but not after the sign-in expires', async () => {
  const store = epic(good);
  await store.auth.complete({});
  await writeFile(join(dir, 'epic/offline'), '');
  await expect(store.getLibrary({ refresh: false })).rejects.toThrow('could not be reached');
  await rm(join(dir, 'epic/offline'));
  await store.getLibrary({ refresh: false });
  await writeFile(join(dir, 'epic/offline'), '');
  expect(await store.getLibrary({ refresh: true })).toHaveLength(2);
  await rm(join(dir, 'epic/user.json'));
  await expect(store.getLibrary({ refresh: true })).rejects.toThrow('expired');
});

it('reads only a well-formed code from the final page', () => {
  expect(readCode(JSON.stringify({ authorizationCode: good }))).toBe(good);
  for (const text of ['', '{}', '{"authorizationCode":null}', '{"authorizationCode":"--delete"}', '<html>']) expect(readCode(text)).toBeNull();
});

it('only keeps a download whose checksum matches', async () => {
  const body = Buffer.from('#!/bin/sh\necho ok\n');
  const tool: Tool = { file: 't-1', label: 'Test', url: 'https://example.invalid/t', sha256: createHash('sha256').update(body).digest('hex') };
  const serve = (data: Buffer, status = 200) => vi.fn(async () => new Response(new Uint8Array(data), { status }));

  await expect(new ToolManager(dir, serve(Buffer.from('evil'))).ensure(tool)).rejects.toMatchObject({ code: 'bad-file' });
  await expect(new ToolManager(dir, serve(body, 404)).ensure(tool)).rejects.toMatchObject({ code: 'unavailable' });
  expect(await readdir(dir)).toEqual([]);

  const download = serve(body);
  const tools = new ToolManager(dir, download);
  const [path] = await Promise.all([tools.ensure(tool), tools.ensure(tool)]);
  expect((await run(path, [])).stdout).toBe('ok\n');
  await new ToolManager(dir, download).ensure(tool);
  expect(download).toHaveBeenCalledTimes(1);
  await writeFile(path, 'tampered');
  await new ToolManager(dir, download).ensure(tool);
  expect(await readFile(path)).toEqual(body);
});

it('takes one program out of a tar archive', async () => {
  const body = Buffer.from('#!/bin/sh\necho ok\n');
  const entry = (name: string, data: Buffer) => {
    const header = Buffer.alloc(512);
    header.write(name);
    header.write(data.length.toString(8).padStart(11, '0'), 124);
    return Buffer.concat([header, data, Buffer.alloc((512 - (data.length % 512)) % 512)]);
  };
  const tar = Buffer.concat([entry('umu/', Buffer.alloc(0)), entry('umu/other', Buffer.from('no')), entry('umu/tool', body), Buffer.alloc(1024)]);
  const tool: Tool = { file: 't-1', label: 'Test', url: 'https://example.invalid/t', member: 'umu/tool', sha256: createHash('sha256').update(body).digest('hex') };
  const tools = (data: Buffer) => new ToolManager(dir, async () => new Response(new Uint8Array(data)));
  await expect(tools(body).ensure(tool)).rejects.toMatchObject({ code: 'bad-file' });
  expect((await run(await tools(tar).ensure(tool), [])).stdout).toBe('ok\n');
});

describe('installing', () => {
  const ref = { store: 'epic' as const, id: 'abc' };
  const context = (abort = new AbortController()) => {
    const seen: number[] = [];
    return { abort, seen, ctx: { signal: abort.signal, progress: (v: number) => void seen.push(v), log: () => {} } };
  };
  const signedIn = async () => {
    const store = epic(good);
    await store.auth.complete({});
    await store.getLibrary({ refresh: false });
    return store;
  };
  const game = async (store: ReturnType<typeof epic>) => (await store.getLibrary({ refresh: false })).find((g) => g.ref.id === 'abc');
  const folder = () => join(dir, 'games/Epic/Apple Test');
  const options = () => ({ directory: join(dir, 'games') });

  it('installs with progress, then uninstalls', async () => {
    const store = await signedIn();
    const { ctx, seen } = context();
    await store.install(ref, options(), ctx);
    expect([seen[0], seen.at(-1)]).toEqual([0, 1]);
    expect(await game(store)).toEqual({ ref, title: 'Apple Test', cloudSaves: 'on', cover: true, installed: true, sizeBytes: 3 * 1024 ** 2 });
    expect(await store.scanInstalled()).toHaveLength(1);
    await expect(store.discard!(ref)).rejects.toMatchObject({ code: 'not-found' });
    await store.uninstall(ref, ctx);
    expect(await game(store)).toEqual({ ref, title: 'Apple Test', cloudSaves: 'on', cover: true, installed: false });
    expect(await readdir(join(dir, 'games/Epic'))).toEqual([]);
  });

  it('cancels with every worker stopped, resumes in place, and blocks a second change meanwhile', async () => {
    const store = await signedIn();
    const { ctx, abort, seen } = context();
    const work = store.install(ref, options(), ctx);
    await vi.waitFor(() => expect(seen.length).toBeGreaterThan(1));
    await expect(store.install({ store: 'epic', id: 'Zed1' }, options(), context().ctx)).rejects.toMatchObject({ code: 'conflict' });
    abort.abort();
    await expect(work).rejects.toThrow();
    const worker = Number(await readFile(join(folder(), 'worker.pid'), 'utf8'));
    expect(() => process.kill(worker, 0)).toThrow();
    expect(await game(store)).toMatchObject({ installed: false, partial: true });
    await store.install(ref, {}, context().ctx);
    expect(await game(store)).toMatchObject({ installed: true });
    expect(await readdir(join(dir, 'games/Epic'))).toEqual(['Apple Test']);
  });

  it('deletes only the unfinished download it created', async () => {
    const store = await signedIn();
    await mkdir(folder(), { recursive: true });
    await writeFile(join(folder(), 'mine.txt'), 'keep');
    const { ctx, abort, seen } = context();
    const work = store.install(ref, options(), ctx);
    await vi.waitFor(() => expect(seen.length).toBeGreaterThan(1));
    abort.abort();
    await expect(work).rejects.toThrow();
    expect((await readdir(join(dir, 'games/Epic'))).sort()).toEqual(['Apple Test', 'Apple Test (abc)']);
    await store.discard!(ref);
    expect(await readdir(join(dir, 'games/Epic'))).toEqual(['Apple Test']);
    expect(await readFile(join(folder(), 'mine.txt'), 'utf8')).toBe('keep');
    expect(await readdir(join(dir, 'epic/tmp'))).toEqual([]);
    expect((await game(store))?.partial).toBeUndefined();
  });

  it('does not trust an install whose downloader crashed', async () => {
    const store = await signedIn();
    await writeFile(join(dir, 'epic/crash'), '');
    await expect(store.install(ref, options(), context().ctx)).rejects.toThrow('did not finish');
    expect(await game(store)).toMatchObject({ installed: false, partial: true });
    expect(await readdir(folder())).toContain('worker.pid');
  });

  it('updates in place, and will not play a half-updated game', async () => {
    const store = await signedIn();
    await store.install(ref, options(), context().ctx);
    const commands = async () => (await readFile(join(dir, 'epic/commands'), 'utf8')).trim().split('\n').slice(1);
    const publish = async (version: string) => {
      await writeFile(join(dir, 'epic/latest'), version);
      await store.getLibrary({ refresh: true });
    };
    expect((await game(store))?.update).toBeUndefined();
    await publish('2');
    expect((await game(store))?.update).toBe('available');

    const { ctx, abort, seen } = context();
    const work = store.update!(ref, ctx);
    await vi.waitFor(() => expect(seen.length).toBeGreaterThan(1));
    abort.abort();
    await expect(work).rejects.toThrow();
    expect(await game(store)).toMatchObject({ installed: true, update: 'unfinished' });
    await expect(store.launch(ref, context().ctx)).rejects.toMatchObject({ code: 'unavailable', message: expect.stringContaining('not finished') as string });
    await expect(store.discard!(ref)).rejects.toMatchObject({ code: 'conflict' }); // it is an installed game

    // A crash: the new version is on record, but the files cannot be trusted.
    await writeFile(join(dir, 'epic/crash'), '');
    await expect(store.update!(ref, context().ctx)).rejects.toThrow('did not finish');
    expect(await game(store)).toMatchObject({ installed: true, update: 'unfinished' });
    await rm(join(dir, 'epic/crash'));
    await store.update!(ref, context().ctx);
    expect(await commands()).toEqual(['update', 'update', 'repair']);
    expect((await game(store))?.update).toBeUndefined();
    expect(await readdir(join(dir, 'games/Epic'))).toEqual(['Apple Test']);

    // The saved list can be older than what gets installed.
    await publish('3');
    await writeFile(join(dir, 'epic/latest'), '4');
    await store.update!(ref, context().ctx);
    expect((await game(store))?.update).toBeUndefined();

    // Nothing is left behind when an unfinished game is removed.
    await publish('5');
    await writeFile(join(dir, 'epic/full'), '');
    await expect(store.update!(ref, context().ctx)).rejects.toThrow('not enough free space');
    await store.uninstall(ref, context().ctx);
    expect(await game(store)).toEqual({ ref, title: 'Apple Test', cloudSaves: 'on', cover: true, installed: false });
  });

  describe('add-ons', () => {
    const start = async () => {
      await mkdir(join(dir, 'epic'), { recursive: true });
      await writeFile(join(dir, 'epic/add-ons'), '');
      return signedIn();
    };
    const commands = async () => (await readFile(join(dir, 'epic/commands'), 'utf8')).trim().split('\n');
    const pak = (id: string) => join(folder(), 'DLC', id, 'data.pak');
    const there = (path: string) => stat(path).then(() => true, () => false);
    const installedIds = async (store: ReturnType<typeof epic>) => (await store.addOns!.list(ref)).filter((a) => a.installed).map((a) => a.id);
    /** Stops the work once `id` is being written. */
    const interrupt = async (work: (ctx: ReturnType<typeof context>['ctx']) => Promise<void>, id: string) => {
      const { ctx, abort } = context();
      const running = work(ctx);
      running.catch(() => {});
      await vi.waitFor(async () => expect(await there(pak(id))).toBe(true), 5000);
      abort.abort();
      await expect(running).rejects.toThrow();
    };

    it('lists the ones that can be installed, and installs them with the game or later', async () => {
      const store = await start();
      expect(await game(store)).toMatchObject({ installed: false, addOns: 2 });
      expect(await store.addOns!.list(ref)).toEqual([
        { id: 'extra1', title: 'Apple Extra Levels', installed: false, downloadBytes: 1024 ** 2, installBytes: 3 * 1024 ** 2 },
        { id: 'extra2', title: 'Apple Soundtrack', installed: false, downloadBytes: 1024 ** 2, installBytes: 3 * 1024 ** 2 },
      ]);
      await expect(store.install(ref, { ...options(), addOns: ['Zed1'] }, context().ctx)).rejects.toMatchObject({ code: 'not-found' });
      await store.install(ref, { ...options(), addOns: ['extra1'] }, context().ctx);
      expect(await commands()).toEqual(['install', 'install extra1']);
      expect(await game(store)).toMatchObject({ installed: true, sizeBytes: 6 * 1024 ** 2 });
      expect((await game(store))?.update).toBeUndefined();
      await store.addOns!.install(ref, ['extra2'], context().ctx);
      expect(await installedIds(store)).toEqual(['extra1', 'extra2']);
      await store.addOns!.uninstall(ref, 'extra1', context().ctx);
      expect(await installedIds(store)).toEqual(['extra2']);
      expect([await there(pak('extra1')), await there(pak('extra2')), await there(folder())]).toEqual([false, true, true]);
      await store.uninstall(ref, context().ctx);
      expect(await installedIds(store)).toEqual([]);
      expect(await readdir(join(dir, 'games/Epic'))).toEqual([]);
    });

    it('finishes interrupted ones, and will not play until then', async () => {
      const store = await start();
      await interrupt((ctx) => store.install(ref, { ...options(), addOns: ['extra1', 'extra2'] }, ctx), 'extra1');
      expect(await game(store)).toMatchObject({ installed: true, update: 'add-ons' });
      await expect(store.launch(ref, context().ctx)).rejects.toThrow('add-on for this game was not finished');
      await expect(store.addOns!.uninstall(ref, 'extra2', context().ctx)).rejects.toMatchObject({ code: 'conflict' });
      await expect(store.update!(ref, context().ctx)).rejects.toMatchObject({ code: 'conflict' });
      await store.addOns!.install(ref, [], context().ctx);
      expect(await installedIds(store)).toEqual(['extra1', 'extra2']);
      expect((await game(store))?.update).toBeUndefined();
    });

    it('remembers the choice when the game itself was interrupted', async () => {
      const store = await start();
      const { ctx, abort, seen } = context();
      const work = store.install(ref, { ...options(), addOns: ['extra2'] }, ctx);
      await vi.waitFor(() => expect(seen.length).toBeGreaterThan(1));
      abort.abort();
      await expect(work).rejects.toThrow();
      expect(await game(store)).toMatchObject({ installed: false, partial: true });
      await store.install(ref, {}, context().ctx);
      expect(await installedIds(store)).toEqual(['extra2']);
    });

    it('deletes only the files of an unfinished one', async () => {
      const store = await start();
      await store.install(ref, { ...options(), addOns: ['extra1'] }, context().ctx);
      await interrupt((ctx) => store.addOns!.install(ref, ['extra2'], ctx), 'extra2');
      await writeFile(join(folder(), 'DLC/mine.txt'), 'keep');
      await writeFile(join(dir, 'epic/offline'), '');
      await expect(store.discard!(ref)).rejects.toMatchObject({ retryable: true });
      expect(await game(store)).toMatchObject({ update: 'add-ons' });
      await rm(join(dir, 'epic/offline'));
      await store.discard!(ref);
      expect((await readdir(join(folder(), 'DLC'))).sort()).toEqual(['extra1', 'mine.txt']);
      expect((await game(store))?.update).toBeUndefined();
      expect(await installedIds(store)).toEqual(['extra1']);
      expect(await readdir(join(dir, 'epic/tmp'))).toEqual([]);
    });

    it('does not trust one whose downloader crashed', async () => {
      const store = await start();
      await store.install(ref, options(), context().ctx);
      await writeFile(join(dir, 'epic/crash'), '');
      await expect(store.addOns!.install(ref, ['extra1'], context().ctx)).rejects.toThrow('did not finish');
      expect(await game(store)).toMatchObject({ update: 'add-ons' });
      expect(await installedIds(store)).toEqual([]);
    });

    it('updates them with the game, and finishes that when interrupted', async () => {
      const store = await start();
      await store.install(ref, { ...options(), addOns: ['extra1', 'extra2'] }, context().ctx);
      await writeFile(join(dir, 'epic/latest'), '2');
      await store.getLibrary({ refresh: true });
      expect((await game(store))?.update).toBe('available');
      const { ctx, abort } = context();
      const work = store.update!(ref, ctx);
      work.catch(() => {});
      await vi.waitFor(async () => expect(await readFile(pak('extra2'), 'utf8')).toBe('2'), 5000);
      abort.abort();
      await expect(work).rejects.toThrow();
      expect(await game(store)).toMatchObject({ update: 'unfinished' });
      await store.update!(ref, context().ctx);
      // The first was already complete, but only checking it proves that.
      expect((await commands()).slice(3)).toEqual(['update', 'update extra1', 'update extra2', 'repair', 'repair extra1', 'update extra2']);
      expect((await game(store))?.update).toBeUndefined();
      // An add-on alone can also have a newer version.
      const cache = join(dir, 'cache.json');
      await writeFile(cache, (await readFile(cache, 'utf8')).replace('"Apple Soundtrack","version":"2"', '"Apple Soundtrack","version":"3"'));
      expect((await game(store))?.update).toBe('available');
    });
  });

  describe('playing', () => {
    const installed = async () => {
      const store = await signedIn();
      await store.install(ref, options(), context().ctx);
      return store;
    };
    const launched = () => vi.waitFor(async () => JSON.parse(await readFile(join(folder(), 'launched.json'), 'utf8')) as { args: string[]; env: Record<string, string> });

    it('runs in its own prefix with the newest usable Proton, until the game closes', async () => {
      const store = await installed();
      for (const name of ['GE-Proton9-20', 'GE-Proton10-9', 'GE-Proton10-25', 'GE-Proton8-30']) {
        await mkdir(join(dir, 'steam/compatibilitytools.d', name), { recursive: true });
        await writeFile(join(dir, 'steam/compatibilitytools.d', name, 'toolmanifest.vdf'), '');
      }
      await mkdir(join(dir, 'steam/compatibilitytools.d/GE-Proton11-1')); // incomplete
      let open = true;
      const playing = store.launch(ref, context().ctx).finally(() => (open = false));
      const { args, env } = await launched();
      expect(args).toEqual([join(folder(), 'bin/game.exe'), '-one', '-AUTH_PASSWORD=hunter2']);
      expect(env).toEqual({
        GAMEID: 'umu-default', STORE: 'egs', WINEPREFIX: join(dir, 'prefixes/epic/abc'), FROM_STORE: '1', LD_PRELOAD: null,
        PROTONPATH: join(dir, 'steam/compatibilitytools.d/GE-Proton10-25'), STEAM_COMPAT_INSTALL_PATH: folder(),
      });
      expect(open).toBe(true);
      await expect(store.uninstall(ref, context().ctx)).rejects.toThrow('Close the game first');
      await expect(store.update!(ref, context().ctx)).rejects.toThrow('Close the game first');
      await expect(store.launch(ref, context().ctx)).rejects.toMatchObject({ code: 'conflict' });
      await writeFile(join(folder(), 'quit'), '');
      expect(await playing).toEqual({ exitCode: 0 });
      const log = await readFile(join(dir, 'logs/epic-abc.log'), 'utf8');
      expect(log).toContain('game.exe');
      expect(log).not.toContain('hunter2');
    });

    it('stops the game when asked, and reports one that fails to start', async () => {
      const store = await installed();
      const { ctx, abort } = context();
      const playing = store.launch(ref, ctx);
      expect((await launched()).env['PROTONPATH']).toBe('GE-Proton');
      abort.abort();
      await expect(playing).rejects.toThrow();
      expect(await readdir(folder())).toContain('stopped');
      await writeFile(join(folder(), 'broken'), '');
      await expect(store.launch(ref, context().ctx)).rejects.toThrow('closed while it was starting');
    });

    it('falls back to offline play only for games that allow it', async () => {
      const store = await installed();
      await writeFile(join(folder(), 'quit'), '');
      await writeFile(join(dir, 'epic/offline'), '');
      await store.launch(ref, context().ctx);
      expect((await launched()).args.at(-1)).toBe('-AUTH_PASSWORD=');
      await store.uninstall(ref, context().ctx);
      await writeFile(join(dir, 'epic/online-only'), '');
      await store.install(ref, options(), context().ctx);
      await expect(store.launch(ref, context().ctx)).rejects.toThrow('cannot be played offline');
    });
  });

  it('explains a full drive and a disconnected one', async () => {
    const store = await signedIn();
    await writeFile(join(dir, 'epic/full'), '');
    await expect(store.install(ref, options(), context().ctx)).rejects.toThrow('not enough free space');
    await rm(join(dir, 'epic/full'));
    await store.install(ref, {}, context().ctx);
    await rename(join(dir, 'games'), join(dir, 'unplugged'));
    await expect(store.uninstall(ref, context().ctx)).rejects.toThrow('not connected');
    expect(await game(store)).toMatchObject({ installed: true });
  });
});

it('offers writable Linux drives and hides their paths', async () => {
  const card = join(dir, 'media/deck/my card');
  await mkdir(card, { recursive: true });
  const mounts = join(dir, 'mounts');
  const escaped = card.replace(' ', '\\040');
  await writeFile(mounts, [
    '/dev/nvme0n1p8 /home ext4 rw 0 0',
    `/dev/mmcblk0p1 ${escaped} ext4 rw,nosuid 0 0`,
    `/dev/sda1 ${escaped} vfat rw 0 0`,
    `/dev/sdb1 ${escaped} ext4 ro 0 0`,
    `/dev/sdc1 ${dir}/media/gone ext4 rw 0 0`,
  ].join('\n'));
  const storage = new Storage(join(dir, 'not/yet/made'), mounts, join(dir, 'media/'));
  const list = await storage.list();
  expect(list.map((l) => l.label)).toEqual(['Internal storage', 'SD card']);
  expect(list.every((l) => l.freeBytes > 0)).toBe(true);
  expect(JSON.stringify(list)).not.toContain(dir);
  expect(await storage.directory(list[1]!.id)).toBe(join(card, 'EveryLauncher'));
  await expect(storage.directory('drive-nope')).rejects.toMatchObject({ code: 'not-found' });
});
