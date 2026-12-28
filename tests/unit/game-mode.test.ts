import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { holdsX, onDeckX } from '../../src/main/runtime/deck-buttons';
import { GameMode } from '../../src/main/runtime/game-mode';
import type { Runner } from '../../src/main/runtime/spawn';

const make = (env: NodeJS.ProcessEnv, fail = false) => {
  const calls: string[] = [];
  const run: Runner = async (command, args) => {
    calls.push([command, ...args].join(' '));
    if (fail) throw new Error('not installed');
    return { code: 0, stdout: '' };
  };
  const now = vi.fn();
  const watcher: { pressed?: () => void; stopped: number } = { stopped: 0 };
  const watch: typeof onDeckX = async (pressed) => {
    watcher.pressed = pressed;
    return () => void watcher.stopped++;
  };
  return { calls, now, press: () => watcher.pressed?.(), watcher, mode: new GameMode(run, env, now as never, undefined, watch) };
};
const layout = (app: string) => `steam -ifrunning steam://forceinputappid/${app}`;

it('switches to a mouse and back to the layout of the app', async () => {
  const { calls, mode, now } = make({ XDG_CURRENT_DESKTOP: 'gamescope', SteamAppId: '3000000001' });
  await mode.useGamepad(); // nothing to undo
  await mode.useMouse();
  await mode.useGamepad();
  await mode.useGamepad();
  mode.endOverrideNow();
  expect(calls).toEqual([layout('413080'), layout('3000000001'), layout('0')]);
  expect(now).not.toHaveBeenCalled();
});

it('gives the controls back when the app closes, and lets new windows through', async () => {
  const { calls, mode, now } = make({ XDG_CURRENT_DESKTOP: 'gamescope' });
  await mode.useMouse();
  mode.endOverrideNow();
  mode.endOverrideNow();
  expect(now).toHaveBeenCalledTimes(1);
  expect(now.mock.calls[0]).toEqual(['steam', ['-ifrunning', 'steam://forceinputappid/0'], expect.objectContaining({ timeout: 5000 })]);
  await mode.showNextWindow();
  expect(calls.at(-1)).toBe('xprop -display :0 -root -f GAMESCOPECTRL_BASELAYER_WINDOW 32c -set GAMESCOPECTRL_BASELAYER_WINDOW 0');
});

it('maximises a window once, and only while it is in front', async () => {
  const clicks: string[] = [];
  let front = '7';
  let size = [1024, 640];
  let missed = 6;
  const run: Runner = async (command, args) => {
    const stdout = (() => {
      if (command === 'xprop') return `GAMESCOPE_FOCUSED_WINDOW(CARDINAL) = ${front}\n`;
      if (args[0] === 'getwindowname') return front === '7' ? 'EA\n' : 'EveryLauncher\n';
      if (args[0] === 'getdisplaygeometry') return '1280 800\n';
      if (args[0] === 'getwindowgeometry') return `WINDOW=7\nX=128\nY=80\nWIDTH=${size[0]}\nHEIGHT=${size[1]}\nSCREEN=0\n`;
      clicks.push(args.join(' '));
      if (missed-- <= 0) size = [1280, 800];
      return '';
    })();
    return { code: 0, stdout };
  };
  const stop = new AbortController();
  const wait = () => new Promise((done) => setTimeout(done, 150));
  const mode = new GameMode(run, { XDG_CURRENT_DESKTOP: 'gamescope' }, undefined, 3);
  size = [520, 720]; // signing in
  const done = mode.keepMaximised({ title: 'EA', minWidth: 900, button: { right: 60, top: 20 } }, stop.signal);
  await wait();
  front = '8';
  size = [1024, 640];
  await wait();
  expect(clicks).toEqual([]);
  front = '7';
  await wait();
  expect(clicks).toEqual(Array(7).fill('mousemove 1092 100 sleep 0.3 click 1'));
  size = [1024, 640]; // the user's choice
  await wait();
  expect(clicks).toHaveLength(7);
  stop.abort();
  await done;
});

it('does nothing outside Game Mode, and never fails', async () => {
  const desktop = make({ XDG_CURRENT_DESKTOP: 'KDE' });
  await desktop.mode.useMouse();
  await desktop.mode.showNextWindow();
  await desktop.mode.endOverride();
  desktop.mode.endOverrideNow();
  expect(desktop.calls).toEqual([]);
  expect(desktop.now).not.toHaveBeenCalled();
  await make({ XDG_CURRENT_DESKTOP: 'gamescope' }, true).mode.useMouse();
});

it('opens the keyboard with X while the mouse layout is on', async () => {
  const { calls, mode, press, watcher } = make({ XDG_CURRENT_DESKTOP: 'gamescope', SteamAppId: '3000000001' });
  await mode.useMouse();
  await mode.useMouse();
  press();
  press(); // still opening
  await new Promise((done) => setTimeout(done, 10));
  const link = 'steam -ifrunning steam://open/keyboard?XPosition=0&YPosition=0&Width=0&Height=0&Mode=0';
  expect(calls.slice(2)).toEqual([link, `${link}&AppID=3000000001`]);
  expect(watcher.stopped).toBe(0);
  await mode.useGamepad();
  expect(watcher.stopped).toBe(1);
});

it('reads X from the interface of the Deck that has every button', async () => {
  const report = (x: boolean, type = 9) => {
    const data = Buffer.alloc(64);
    data.set([1, 0, type, 0x40]);
    data[8] = x ? 0x40 : 0x80;
    return data;
  };
  expect([holdsX(report(true)), holdsX(report(false)), holdsX(report(true, 4)), holdsX(Buffer.alloc(3))]).toEqual([true, false, null, null]);

  const dir = await mkdtemp(join(tmpdir(), 'el-hid-'));
  const add = async (name: string, id: string, descriptor: number[], data: Buffer) => {
    await mkdir(join(dir, 'class', name, 'device'), { recursive: true });
    await writeFile(join(dir, 'class', name, 'device/uevent'), `DRIVER=x\nHID_ID=${id}\n`);
    await writeFile(join(dir, 'class', name, 'device/report_descriptor'), Buffer.from(descriptor));
    await writeFile(join(dir, name), data);
  };
  const presses = Buffer.concat([true, false, true, true, false, true].map((x) => report(x)));
  await add('hidraw0', '0003:000028DE:00001205', [5, 1, 9], presses);
  await add('hidraw1', '0003:0000045E:00001205', [6, 255, 255], presses);
  await add('hidraw2', '0003:000028DE:00001205', [6, 255, 255], presses);
  const pressed = vi.fn();
  const stop = await onDeckX(pressed, join(dir, 'class'), dir);
  await new Promise((done) => setTimeout(done, 130));
  stop();
  stop();
  expect(pressed).toHaveBeenCalledTimes(2); // not the one that was already held
  (await onDeckX(pressed, join(dir, 'none'), dir))();
  await rm(dir, { recursive: true });
});
