import { execFile, spawn } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, expect, it } from 'vitest';

let dir: string;
const mount = () => join(dir, 'mount');
const copies = () => join(dir, 'data/app');
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'el launch-')); // with a space, on purpose
  await mkdir(mount());
  await writeFile(join(mount(), 'everylauncher'), (await readFile('packaging/launch.sh', 'utf8')).replace('@BUILD_ID@', 'build2'));
  await writeFile(join(mount(), 'everylauncher.bin'), '#!/bin/sh\nprintf "%s\\n" "$0" "$LD_LIBRARY_PATH" "$APPDIR" "$@"\n');
  for (const name of ['everylauncher', 'everylauncher.bin']) await chmod(join(mount(), name), 0o755);
});
afterEach(() => rm(dir, { recursive: true }));

const start = async (extra: Record<string, string> = {}) => {
  const env = { PATH: process.env['PATH'], APPIMAGE: '/a', APPDIR: mount(), LD_LIBRARY_PATH: `${mount()}/usr/lib:/other`, EVERYLAUNCHER_DATA_DIR: join(dir, 'data'), ...extra };
  return (await promisify(execFile)(join(mount(), 'everylauncher'), ['--run', 'epic:a b'], { env })).stdout.trimEnd().split('\n');
};

it('runs from one copy per build, even when started twice at once', async () => {
  const copy = join(copies(), 'build2');
  const expected = [join(copy, 'everylauncher.bin'), `${copy}/usr/lib:/other`, copy, '--run', 'epic:a b'];
  expect(await Promise.all([start(), start(), start()])).toEqual([expected, expected, expected]);
  await rm(join(mount(), 'everylauncher.bin')); // the copy no longer needs the AppImage
  expect(await start()).toEqual(expected);
  expect(await readdir(copies())).toEqual(['build2']);
});

it('removes older builds, but not one in use or a copy being made', async () => {
  for (const name of ['old', 'used', '.new.busy', '.new.stale']) await mkdir(join(copies(), name), { recursive: true });
  await utimes(join(copies(), '.new.stale'), 1, 1);
  await promisify(execFile)('cp', ['-L', '/bin/bash', join(copies(), 'used/everylauncher.bin')]);
  const running = spawn(join(copies(), 'used/everylauncher.bin'), ['-c', 'read']);
  await new Promise((done) => running.once('spawn', done));
  await start();
  running.kill();
  expect((await readdir(copies())).sort()).toEqual(['.new.busy', 'build2', 'used']);
});

it('runs in place when it cannot make a copy, or outside an AppImage', async () => {
  await mkdir(join(dir, 'data'));
  await writeFile(copies(), 'not a folder');
  expect((await start())[0]).toBe(join(mount(), 'everylauncher.bin'));
  expect((await start({ APPIMAGE: '' }))[0]).toBe(join(mount(), 'everylauncher.bin'));
});
