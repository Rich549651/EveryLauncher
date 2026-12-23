import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { ConfigStore } from '../../src/main/config/store';
import { avoidDoubleTyping, childEnv } from '../../src/main/runtime/env';
import { JobManager } from '../../src/main/runtime/jobs';
import { redact, run } from '../../src/main/runtime/spawn';
import { createMockStores } from '../../src/main/stores/mock';
import { StoreRegistry } from '../../src/main/stores/registry';
import { requests } from '../../src/shared/ipc';

it('removes Steam and AppImage variables from child environments', () => {
  const env = childEnv(
    { LD_PRELOAD: 'x', LD_LIBRARY_PATH: 'y', APPDIR: '/tmp/.mount', PATH: '/tmp/.mount/usr/bin:/usr/bin:/tmp/.mount2', HOME: '/h' },
    { WINEPREFIX: '/p' },
  );
  expect(env).toEqual({ PATH: '/usr/bin:/tmp/.mount2', HOME: '/h', WINEPREFIX: '/p' });
});

it("replaces only Steam's input method", () => {
  for (const [before, after] of [['Steam', 'gtk-im-context-simple'], ['ibus', 'ibus'], [undefined, undefined]]) {
    const env = { GTK_IM_MODULE: before };
    avoidDoubleTyping(env);
    expect(env.GTK_IM_MODULE).toBe(after);
  }
});

it('redacts secrets', () => {
  const line = redact('access_token=abc123 "refresh_token": "def456" Authorization: Bearer ghi789 title=ok');
  expect(line).not.toMatch(/abc123|def456|ghi789/);
  expect(line).toContain('title=ok');
});

it('passes arguments literally, without a shell', async () => {
  expect(await run('/bin/echo', ['$HOME; echo no'])).toEqual({ code: 0, stdout: '$HOME; echo no\n' });
  await expect(run('/no/such/program', [])).rejects.toThrow();
});

it('tracks jobs, blocks duplicates and reports cancellation', async () => {
  const jobs = new JobManager(() => {}, 0);
  const game = { store: 'epic' as const, id: 'a' };
  const request = { kind: 'install' as const, label: 'A', store: 'epic' as const, game };
  const id = jobs.start(request, (ctx) => new Promise((_, reject) => ctx.signal.addEventListener('abort', () => reject(new Error()))));
  expect(() => jobs.start(request, async () => {})).toThrow(/already in progress/);
  jobs.cancel(id);
  await vi.waitFor(() => expect(jobs.list()[0]).toMatchObject({ state: 'cancelled' }));
  jobs.start(request, () => Promise.reject(new Error('secret path')));
  await vi.waitFor(() => expect(jobs.list()[1]).toMatchObject({ state: 'failed', error: 'Something went wrong.' }));
});

it('stores the artwork key owner-only and never returns it', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'el-config-'));
  const config = new ConfigStore(dir);
  expect(await config.setArtworkKey('k')).toEqual({ hasArtworkKey: true });
  expect(await config.settings()).toEqual({ hasArtworkKey: true });
  expect((await stat(join(dir, 'secrets.json'))).mode & 0o777).toBe(0o600);
  await config.update({ steamAccountId: 3 });
  expect(await readFile(join(dir, 'config.json'), 'utf8')).not.toContain('"k"');
  await rm(dir, { recursive: true });
});

it('lists only ready stores and rejects unsafe ids', async () => {
  const registry = new StoreRegistry(createMockStores());
  const games = await registry.library(false);
  expect(games).toHaveLength(24);
  expect(new Set(games.map((g) => g.ref.store))).toEqual(new Set(['epic']));
  for (const id of ['--help', '../x', 'a b', '', 'a;b']) {
    expect(requests['games:launch'].safeParse({ ref: { store: 'epic', id } }).success).toBe(false);
  }
  expect(requests['games:launch'].safeParse({ ref: { store: 'steam', id: 'a' } }).success).toBe(false);
});
