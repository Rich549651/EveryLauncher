import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { run } from '../../src/main/runtime/spawn';
import { Storage } from '../../src/main/runtime/storage';
import { ToolManager, type Tool } from '../../src/main/runtime/tools';
import { createEpicStore } from '../../src/main/stores/epic';
import { EpicInstalls } from '../../src/main/stores/epic/installs';
import { Legendary } from '../../src/main/stores/epic/legendary';

vi.mock('electron', () => ({}));
const { readCode } = await import('../../src/main/stores/epic/login');

let dir: string;
beforeEach(async () => (dir = await mkdtemp(join(tmpdir(), 'el-epic-'))));
afterEach(() => rm(dir, { recursive: true }));

const good = 'a'.repeat(32);
const epic = (code: string | null) => {
  const legendary = new Legendary(join(dir, 'epic'), async () => resolve('tests/fixtures/fake-legendary.py'), run);
  return createEpicStore({ legendary, installs: new EpicInstalls(legendary, join(dir, 'partials.json')), cacheFile: join(dir, 'cache.json'), login: { open: async () => code, cancel: () => {} } });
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
    expect(await game(store)).toEqual({ ref, title: 'Apple Test', installed: true, sizeBytes: 3 * 1024 ** 2 });
    expect(await store.scanInstalled()).toHaveLength(1);
    await expect(store.discard!(ref)).rejects.toMatchObject({ code: 'not-found' });
    await store.uninstall(ref, ctx);
    expect(await game(store)).toEqual({ ref, title: 'Apple Test', installed: false });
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
