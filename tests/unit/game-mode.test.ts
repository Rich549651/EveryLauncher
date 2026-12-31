import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { expect, it, vi } from 'vitest';
import { holdsX, onDeckX } from '../../src/main/runtime/deck-buttons';
import { GameMode } from '../../src/main/runtime/game-mode';
import { steamMovesPad, type startPadMouse } from '../../src/main/runtime/pad-mouse';
import { steamWindow, type watchSteamInput } from '../../src/main/runtime/steam-input';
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
  const pads: boolean[] = [];
  const pad: typeof startPadMouse = async (pressed) => ({ stop: await watch(pressed), pause: (paused) => void pads.push(paused) });
  const steam: { changed: (steam: boolean) => void } = { changed: () => {} };
  const watchSteam: typeof watchSteamInput = async (changed) => {
    steam.changed = changed;
    return () => {};
  };
  return { calls, now, pads, steam, press: () => watcher.pressed?.(), watcher, mode: new GameMode(run, env, now as never, undefined, watch, pad, 0, watchSteam) };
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
  expect(watcher.stopped).toBe(2); // the Deck's own buttons, and other controllers
  await mode.useMouse();
  await mode.useGamepad();
  expect(watcher.stopped).toBe(4);
  // Off and on again before the first time was ready: everything runs once.
  let running = 0;
  const count: typeof onDeckX = async () => {
    running++;
    return () => void running--;
  };
  const quick = new GameMode(async () => ({ code: 0, stdout: '' }), { XDG_CURRENT_DESKTOP: 'gamescope' }, vi.fn() as never, undefined, count, async (pressed) => ({ stop: await count(pressed), pause: () => {} }), 30, async () => () => {});
  const first = quick.useMouse();
  await new Promise((done) => setTimeout(done, 5));
  await quick.useGamepad();
  await Promise.all([first, quick.useMouse()]);
  expect(running).toBe(2);
  await quick.useGamepad();
  expect(running).toBe(0);
});

it('hands the controls to Steam while its keyboard is open', async () => {
  const { calls, mode, steam, pads, press } = make({ XDG_CURRENT_DESKTOP: 'gamescope', SteamAppId: '3000000001' });
  const settled = () => new Promise((done) => setTimeout(done, 10));
  await mode.useMouse();
  steam.changed(true);
  await settled();
  press(); // deletes a letter, so it must not ask for the keyboard again
  await mode.useMouse(); // another window of the same client
  await settled();
  steam.changed(false);
  await settled();
  expect(calls).toEqual([layout('413080'), layout('769'), layout('769'), layout('413080')]);
  expect(pads).toEqual([true, false]);
  // Quickly there and back: only the last one counts.
  steam.changed(true);
  steam.changed(false);
  await settled();
  expect(calls.at(-1)).toBe(layout('413080'));
  await mode.useGamepad();
  const before = calls.length;
  steam.changed(true);
  await settled();
  expect(calls).toHaveLength(before);
  expect(calls.at(-1)).toBe(layout('0'));

  expect(steamWindow('GAMESCOPE_FOCUSABLE_WINDOWS(CARDINAL) = 58720273, 3000000001, 11183, 31457333, 769, 2176\n')).toBe('31457333');
  expect(steamWindow('GAMESCOPE_FOCUSABLE_WINDOWS(CARDINAL) = 769, 5, 6\n')).toBeUndefined();
  expect(steamWindow('GAMESCOPE_FOCUSABLE_WINDOWS:  not found.\n')).toBeUndefined();
});

it('leaves an Xbox controller to Steam only when it has a mouse layout there', () => {
  const forced = (app: string) => `[x] OnFocusWindowChanged URL Forcing to window type: k_EWindowTypeGame, ${app}\n`;
  const loaded = (app: string, controller: number, file: string) => `[x] Loaded Config for Local Selection Path for App ID ${app}, Controller ${controller}: ${file}\n`;
  const deck = loaded('413080', 15, 'controller_base/desktop_neptune.vdf');
  const usual = forced('413080') + deck + loaded('413080', 0, 'controller_base/empty.vdf');
  const chosen = forced('413080') + deck + loaded('413080', 0, 'controller_base/desktop_xboxone.vdf');
  expect([usual, chosen, chosen + usual, usual + loaded('5', 0, 'a/pad.vdf'), ''].map((log) => steamMovesPad(log, '413080'))).toEqual([false, true, false, false, false]);
});

it('turns the sticks and triggers of an Xbox controller into a mouse', async () => {
  // Without a controller: only what it makes of the signals, as recorded from a real one.
  const test = `
import json, runpy, sys
Pad = runpy.run_path(sys.argv[1])['Pad']
def total(pad, seconds=1.0):
    sums = {}
    for _ in range(int(seconds / 0.008)):
        for _, code, value in pad.move(0.008): sums[code] = sums.get(code, 0) + value
    return sums
stick = lambda value=32768: (value, 0, 65535)
make = lambda: Pad({0: stick(), 1: stick(), 2: stick(31801), 5: stick(32819), 9: (0, 0, 1023), 10: (0, 0, 1023)})
out, pad = {}, make()
out['rest'] = [pad.moving(), total(pad)]
pad.handle(3, 2, 65535); out['right'] = [pad.moving(), total(pad)]
pad.handle(3, 2, 39000); out['small'] = total(pad)
pad = make(); pad.handle(3, 1, 65535); out['scroll'] = total(pad)
pad = make(); out['click'] = [pad.handle(3, 9, v)[0] for v in (300, 600, 1023, 300, 100)]
out['menu'] = pad.handle(3, 10, 1023)[0]
out['x'] = [pad.handle(1, 307, 1)[1], pad.handle(1, 307, 0)[1], pad.handle(1, 304, 1)[1]]
cable = Pad({0: (0, -32768, 32767), 1: (0, -32768, 32767), 2: (0, 0, 255), 3: (0, -32768, 32767), 4: (0, -32768, 32767), 5: (0, 0, 255)})
out['cable'] = [cable.moving(), cable.handle(3, 5, 255)[0]]; cable.handle(3, 4, -32768); out['up'] = total(cable)
print(json.dumps(out))`;
  const { stdout } = await promisify(execFile)('python3', ['-I', '-c', test, resolve('src/main/runtime/pad-mouse.py')]);
  const out = JSON.parse(stdout) as Record<string, never>;
  expect(out['rest']).toEqual([false, {}]);
  const near = (value: number) => expect.closeTo(value, -1) as number;
  expect(out['right']).toEqual([true, { 0: near(1300), 1: expect.closeTo(0, -1) as number }]); // a real stick rests slightly off centre
  expect(out['small']!['0']).toBeGreaterThan(0);
  expect(out['small']!['0']).toBeLessThan(40);
  expect(out['scroll']).toEqual({ 8: expect.closeTo(-14, -0.5) as number });
  expect(out['click']).toEqual([[], [[1, 272, 1]], [], [], [[1, 272, 0]]]);
  expect(out['menu']).toEqual([[1, 273, 1]]);
  expect(out['x']).toEqual([true, false, false]);
  expect(out['cable']).toEqual([false, [[1, 272, 1]]]);
  expect(out['up']).toEqual({ 1: near(-1300) });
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
