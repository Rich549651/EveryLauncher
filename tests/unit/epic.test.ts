import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { run } from '../../src/main/runtime/spawn';
import { ToolManager, type Tool } from '../../src/main/runtime/tools';
import { createEpicStore } from '../../src/main/stores/epic';
import { Legendary } from '../../src/main/stores/epic/legendary';

vi.mock('electron', () => ({}));
const { readCode } = await import('../../src/main/stores/epic/login');

let dir: string;
beforeEach(async () => (dir = await mkdtemp(join(tmpdir(), 'el-epic-'))));
afterEach(() => rm(dir, { recursive: true }));

const good = 'a'.repeat(32);
const epic = (code: string | null) => {
  const legendary = new Legendary(join(dir, 'epic'), async () => resolve('tests/fixtures/fake-legendary.py'), run);
  return createEpicStore({ legendary, cacheFile: join(dir, 'cache.json'), login: { open: async () => code, cancel: () => {} } });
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
