import { mkdir, mkdtemp, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { Program } from '../../src/main/runtime/processes';
import { Proton } from '../../src/main/runtime/proton';
import type { Runner } from '../../src/main/runtime/spawn';
import type { JobContext } from '../../src/main/stores/adapter';
import { createUbisoftStore } from '../../src/main/stores/ubisoft';
import { findGames, parseInstalls } from '../../src/main/stores/ubisoft/games';

const PROGRAM = 'C:\\Program Files (x86)\\Ubisoft\\Ubisoft Game Launcher\\UbisoftConnect.exe';
const REGISTRY = String.raw`WINE REGISTRY Version 2

[Software\\Wow6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Uplay] 1
"DisplayName"="Ubisoft Connect"

[Software\\Wow6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Uplay Install 635] 1
"DisplayName"="Test\x2122 Game"

[Software\\Wow6432Node\\Ubisoft\\Launcher\\Installs] 1

[Software\\Wow6432Node\\Ubisoft\\Launcher\\Installs\\635] 1
"InstallDir"="C:/Program Files (x86)/Ubisoft/Ubisoft Game Launcher/games/Test Game/"
"Language"="en-US"

[Software\\Wow6432Node\\Ubisoft\\Launcher\\Installs\\70] 1
"InstallDir"="D:\\Other\\"

[Software\\Wow6432Node\\Ubisoft\\Launcher\\Installs\\71] 1
"InstallDir"="D:\\Removed\\"
`;

let dir: string;
let server: Server;
let open: Program[];
let starts: (readonly string[])[];
let stages: (string | undefined)[];
let onStart: () => Promise<void> | void;
/** The installer ends by itself; the client does not. */
let endsItself: boolean;
let status: number;
let store: ReturnType<typeof createUbisoftStore>;
const prefix = () => join(dir, 'prefixes/ubisoft/client');
const client = () => join(prefix(), 'drive_c/Program Files (x86)/Ubisoft/Ubisoft Game Launcher');
const game = () => join(client(), 'games/Test Game');

const run: Runner = async (_tool, args, options) => {
  starts.push(args);
  await onStart();
  if (!endsItself && !options!.signal!.aborted) await new Promise((done) => options!.signal!.addEventListener('abort', done, { once: true }));
  open = [];
  return { code: 0, stdout: '' };
};
const job = (): JobContext => ({ signal: new AbortController().signal, progress: () => {}, log: () => {}, stage: (text) => stages.push(text) });
const installClient = async () => {
  await mkdir(client(), { recursive: true });
  await writeFile(join(client(), 'upc.exe'), '');
};
const installGames = async () => {
  await mkdir(game(), { recursive: true });
  await writeFile(join(game(), 'Game.exe'), '');
  await mkdir(join(dir, 'card/Other'), { recursive: true });
  await writeFile(join(dir, 'card/Other/a.exe'), '');
  await mkdir(join(prefix(), 'dosdevices'));
  await symlink(join(dir, 'card'), join(prefix(), 'dosdevices/d:'));
  await writeFile(join(prefix(), 'system.reg'), REGISTRY);
};

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'el-ubi-'));
  [open, starts, stages, onStart, endsItself, status] = [[], [], [], () => {}, false, 200];
  await mkdir(join(dir, 'steam/steamapps/common/Proton 11.0'), { recursive: true });
  await writeFile(join(dir, 'steam/steamapps/common/Proton 11.0/toolmanifest.vdf'), '');
  server = createServer((_request, response) => response.writeHead(status, { 'content-length': 12 }).end('MZ installer'));
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  store = createUbisoftStore({
    proton: new Proton({ steamRoot: join(dir, 'steam'), prefixes: join(dir, 'prefixes'), logs: join(dir, 'logs') }, async () => '/umu', run),
    downloads: join(dir, 'ubisoft'),
    installer: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
    timing: { poll: 5, clientGone: 40, gameGone: 60, settled: 30, asking: 5_000 },
    // Games are in the client's folder, so they are also found there.
    programs: async (folder, only) =>
      open.flatMap(({ pid, file }) => (only && !only.includes(pid) ? [] : folder === client() ? [{ pid, file }] : folder === game() && file.startsWith('games/Test Game/') ? [{ pid, file: file.slice(16) }] : [])),
  });
});
afterEach(async () => {
  server.close();
  await rm(dir, { recursive: true });
});

it('sets up Ubisoft Connect with an installer that ends by itself', async () => {
  expect(await store.getStatus()).toEqual({ state: 'needs-setup' });
  endsItself = true;
  await expect(store.setup!.install(job())).rejects.toThrow('Ubisoft Connect could not be installed');
  onStart = installClient;
  await store.setup!.install(job());
  expect(starts[1]).toEqual([join(dir, 'ubisoft/installer.exe'), '/S']);
  expect(stages).toContain('Downloading Ubisoft Connect (100%)');
  await expect(stat(join(dir, 'ubisoft/installer.exe'))).rejects.toThrow();
  expect(await store.getStatus()).toMatchObject({ state: 'ready', message: expect.stringContaining('sign in') });
  status = 503;
  await expect(store.setup!.repair(job())).rejects.toThrow('could not be downloaded');
});

it('finds installed games in the registry', async () => {
  await installClient();
  await installGames();
  // Still downloading.
  await mkdir(join(dir, 'card/Removed/uplay_download'), { recursive: true });
  await writeFile(join(dir, 'card/Removed/uplay_install.state'), '');
  expect(parseInstalls(REGISTRY).map(({ id }) => id)).toEqual(['635', '70', '71']);
  expect(await findGames(prefix())).toEqual([
    { id: '635', title: 'Test™ Game', installPath: game() },
    { id: '70', title: 'Other', installPath: join(dir, 'card/Other') },
  ]);
  expect(await store.getStatus()).toEqual({ state: 'ready' });
});

it('plays a game that is inside the folder of the client', async () => {
  await installClient();
  await installGames();
  let closed = 0;
  const running = [{ pid: 1, file: 'upc.exe' }, { pid: 2, file: 'UplayService.exe' }];
  onStart = () => {
    open = running;
    setTimeout(() => (open = [...running, { pid: 9, file: 'games/Test Game/Game.exe' }]), 30);
    setTimeout(() => {
      closed = Date.now();
      // The client stays, and still has the program of the game open.
      open = [...running, { pid: 1, file: 'games/Test Game/Game.exe' }];
    }, 160);
  };
  await store.launch({ store: 'ubisoft', id: '635' }, job());
  expect(closed).toBeGreaterThan(0);
  expect(Date.now() - closed).toBeGreaterThanOrEqual(55);
  expect(starts[0]).toEqual([PROGRAM, 'uplay://launch/635/0']);
  expect(stages).toEqual(['Starting through Ubisoft Connect', undefined]);
});

it('ends when the client is closed, although its service stays', async () => {
  await installClient();
  onStart = () => {
    open = [{ pid: 1, file: 'upc.exe' }, { pid: 2, file: 'UplayService.exe' }];
    setTimeout(() => (open = open.slice(1)), 30);
  };
  await store.setup!.open(job());
  expect(starts[0]).toEqual([PROGRAM]);
});

it('goes on while the game runs without the client', async () => {
  await installClient();
  await installGames();
  let closed = 0;
  onStart = () => {
    open = [{ pid: 1, file: 'upc.exe' }, { pid: 9, file: 'games/Test Game/Game.exe' }];
    setTimeout(() => (open = open.slice(1)), 40);
    setTimeout(() => {
      closed = Date.now();
      open = [];
    }, 160);
  };
  await store.launch({ store: 'ubisoft', id: '635' }, job());
  expect(closed).toBeGreaterThan(0);
});
