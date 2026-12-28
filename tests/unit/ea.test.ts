import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { findOnSteam } from '../../src/main/artwork/steam-store';
import { programsIn, type Program } from '../../src/main/runtime/processes';
import { Proton } from '../../src/main/runtime/proton';
import type { Runner } from '../../src/main/runtime/spawn';
import type { JobContext } from '../../src/main/stores/adapter';
import { createEaStore } from '../../src/main/stores/ea';
import { findGames, installFolders, parseInstallerData } from '../../src/main/stores/ea/games';

const xml = (ids: string[], title: string, program = 'Game\\Play.exe') => `<?xml version="1.0"?>
<DiPManifest><!-- <contentID>no</contentID> --><contentIDs>${ids.map((id) => `<contentID>${id}</contentID>`).join('')}</contentIDs>
<gameTitles><gameTitle locale="de_DE">Spiel</gameTitle><gameTitle locale="en_US">${title}</gameTitle></gameTitles>
<runtime><launcher uid="1"><filePath>[HKEY_LOCAL_MACHINE\\SOFTWARE\\X\\Install Dir]Trial.exe</filePath><trial>1</trial></launcher>
<launcher uid="2"><filePath>[HKEY_LOCAL_MACHINE\\SOFTWARE\\X\\Install Dir]${program}</filePath><trial>0</trial></launcher></runtime></DiPManifest>`;

let dir: string;
let server: Server;
let open: Program[];
let starts: { args: readonly string[]; env: Record<string, string> }[];
let stages: (string | undefined)[];
let layouts: string[];
let onStart: (args: readonly string[]) => Promise<void> | void;
let store: ReturnType<typeof createEaStore>;
const prefix = () => join(dir, 'prefixes/ea/client');
const app = () => join(prefix(), 'drive_c/Program Files/Electronic Arts/EA Desktop');
const games = () => join(prefix(), 'drive_c/Program Files/EA Games');

/** Runs until it is stopped, as the real client does. */
const run: Runner = async (_tool, args, options) => {
  starts.push({ args, env: options!.env! });
  await onStart(args);
  if (!options!.signal!.aborted) await new Promise((done) => options!.signal!.addEventListener('abort', done, { once: true }));
  open = [];
  return { code: 130, stdout: '' };
};
const job = (abort = new AbortController()): JobContext => ({ signal: abort.signal, progress: () => {}, log: () => {}, stage: (text) => stages.push(text) });
const installClient = async () => {
  await mkdir(join(app(), '13.1/EA Desktop'), { recursive: true });
  await writeFile(join(app(), '13.1/EA Desktop/EADesktop.exe'), '');
};
const installGame = async (path: string, data: string) => {
  await mkdir(join(path, '__Installer'), { recursive: true });
  await mkdir(join(path, 'game'), { recursive: true });
  await writeFile(join(path, '__Installer/installerdata.xml'), data);
};
const CLIENT = { pid: 1, file: '13.1/EA Desktop/EADesktop.exe' };
const SERVICE = { pid: 2, file: '13.1/EA Desktop/EABackgroundService.exe' };

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'el-ea-'));
  open = [];
  starts = [];
  stages = [];
  layouts = [];
  onStart = () => {};
  await mkdir(join(dir, 'steam/steamapps/common/Proton 11.0'), { recursive: true });
  await writeFile(join(dir, 'steam/steamapps/common/Proton 11.0/toolmanifest.vdf'), '');
  server = createServer((request, response) => response.writeHead(request.url === '/gone.exe' ? 404 : 200).end('MZ installer'));
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  store = make('/app.exe');
});
afterEach(async () => {
  server.close();
  await rm(dir, { recursive: true });
});
const make = (path: string) =>
  createEaStore({
    proton: new Proton({ steamRoot: join(dir, 'steam'), prefixes: join(dir, 'prefixes'), logs: join(dir, 'logs') }, async () => '/umu', run),
    controls: { useMouse: async () => void layouts.push('mouse'), useGamepad: async () => void layouts.push('gamepad'), keepMaximised: async () => {} },
    downloads: join(dir, 'ea'),
    installer: `http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`,
    timing: { poll: 5, clientGone: 40, gameGone: 60, settled: 30, asking: 100 },
    programs: async (folder, only) => open.filter(({ pid, file }) => (!only || only.includes(pid)) && (file.startsWith('13.1/') ? folder === app() : folder.startsWith(games()))),
  });

it('sets up the EA App, waits for its components, and closes it', async () => {
  expect(await store.getStatus()).toEqual({ state: 'needs-setup' });
  expect(await store.getLibrary({ refresh: true })).toEqual([]);
  let componentsDone = 0;
  onStart = async ([exe]) => {
    expect(await readFile(exe!, 'utf8')).toBe('MZ installer');
    await installClient();
    open = [CLIENT, { pid: 3, file: 'VC/vc_redist.exe' }];
    setTimeout(() => {
      componentsDone = Date.now();
      open = [CLIENT];
    }, 80);
  };
  await store.setup!.install(job());
  expect(Date.now() - componentsDone).toBeGreaterThanOrEqual(25);
  expect(starts[0]!.args.slice(1)).toEqual(['/quiet', '/norestart']);
  expect(starts[0]!.env).toMatchObject({ WINEPREFIX: prefix(), PROTONPATH: join(dir, 'steam/steamapps/common/Proton 11.0') });
  expect(await store.getStatus()).toMatchObject({ state: 'ready', message: expect.stringContaining('sign in') });
});

it('reports a failed download or installation, and can be cancelled', async () => {
  await expect(make('/gone.exe').setup!.install(job())).rejects.toThrow('could not be downloaded');
  expect(starts).toHaveLength(0);
  const abort = new AbortController();
  onStart = () => abort.abort();
  await expect(store.setup!.repair(job(abort))).rejects.toThrow();
  expect(starts[0]!.args[1]).toBe('/repair');
  expect(await store.getStatus()).toEqual({ state: 'needs-setup' });
  await expect(store.setup!.open(job())).rejects.toThrow('Set up the EA App');
});

it('ends when the user closes the client, although its service stays', async () => {
  await installClient();
  onStart = () => {
    open = [CLIENT, SERVICE];
    setTimeout(() => (open = [SERVICE]), 40);
    setTimeout(() => (open = [CLIENT, SERVICE]), 60); // restarted by an update
    setTimeout(() => (open = [SERVICE]), 120);
  };
  const started = Date.now();
  await store.setup!.open(job());
  expect(Date.now() - started).toBeGreaterThanOrEqual(155);
  expect(layouts).toEqual(['mouse', 'gamepad']);
  expect(starts[0]!.args).toEqual(['C:\\Program Files\\Electronic Arts\\EA Desktop\\EA Desktop\\EADesktop.exe']);
});

it('plays a game until it closes, then gives the client time for cloud saves', async () => {
  await installClient();
  await installGame(join(games(), 'Test'), xml(['71', '72'], 'Test &amp; Co™'));
  await writeFile(join(games(), 'Test/game/play.EXE'), '');
  expect(await store.getLibrary({ refresh: false })).toEqual([{ ref: { store: 'ea', id: '71' }, title: 'Test & Co™', installed: true, cover: true }]);
  let closed = 0;
  onStart = () => {
    open = [CLIENT, { pid: 99 + 1, file: '__Installer/Touchup.exe' }];
    setTimeout(() => (open = [CLIENT, { pid: 101, file: 'Launcher.exe' }]), 30);
    setTimeout(() => (open = [CLIENT, { pid: 1, file: 'Game/Play.exe' }]), 60); // only checks the game
    setTimeout(() => (open = [CLIENT, { pid: 102, file: 'Game/Play.exe' }]), 80);
    setTimeout(() => {
      closed = Date.now();
      open = [CLIENT, SERVICE, { pid: 1, file: 'Game/Play.exe' }, { pid: 2, file: 'Game/Play.exe' }];
    }, 160);
  };
  await store.launch({ store: 'ea', id: '71' }, job());
  expect(Date.now() - closed).toBeGreaterThanOrEqual(55);
  expect(Date.now() - closed).toBeLessThan(1_000);
  expect(starts[0]!.args).toEqual(['C:\\Program Files\\Electronic Arts\\EA Desktop\\EA Desktop\\EALauncher.exe', 'origin2://game/launch?offerIds=71,72&autoDownload=1']);
  expect(starts[0]!.env['STEAM_COMPAT_INSTALL_PATH']).toBe(join(games(), 'Test'));
  expect(stages).toEqual(['Starting through the EA App', undefined]);
  expect(layouts).not.toContain('mouse');

  // It takes long, so the client probably wants something from the user first.
  onStart = () => {
    open = [CLIENT];
    setTimeout(() => expect(layouts.at(-1)).toBe('mouse'), 150);
    setTimeout(() => (open = [CLIENT, { pid: 103, file: 'Game/Play.exe' }]), 200);
    setTimeout(() => {
      expect(layouts.at(-1)).toBe('gamepad');
      open = [];
    }, 260);
  };
  await store.launch({ store: 'ea', id: '71' }, job());
  expect(layouts).toContain('mouse');
  await expect(store.launch({ store: 'ea', id: '9' }, job())).rejects.toThrow('no longer installed');
});

it('finds games on other drives, and not unfinished downloads', async () => {
  const card = join(dir, 'card');
  await installGame(join(card, 'Big Game™'), xml(['OFB-EAST:1'], 'Big Game'));
  await writeFile(join(card, 'Big Game™/game/play.exe'), '');
  await installGame(join(games(), 'Half'), xml(['5'], 'Half'));
  await mkdir(join(prefix(), 'dosdevices'));
  await symlink(card, join(prefix(), 'dosdevices/d:'));
  await writeFile(join(prefix(), 'system.reg'), '[Software\\\\X]\n"Install Dir"="D:\\\\big game\\x2122\\\\"\n"Install Dir"="C:\\\\..\\\\up"\n"Install Dir"="relative"\n');
  expect(await findGames(prefix())).toEqual([{ id: 'OFB-EAST:1', title: 'Big Game', contentIds: ['OFB-EAST:1'], installPath: join(card, 'Big Game™') }]);
  expect(installFolders('"Install Dir"="C:\\\\A\\\\"\n"Install Dir"="C:\\\\A"')).toEqual(['C:\\A']);
});

it('reads UTF-16 descriptions and refuses unusable ones', () => {
  const utf16 = Buffer.from(`\ufeff${xml(['8', '-bad', 'a/b'], '<![CDATA[Ünï & co]]>')}`, 'utf16le');
  expect(parseInstallerData(utf16, 'x')).toMatchObject({ contentIds: ['8'], title: 'Ünï & co', programs: ['Game\\Play.exe'] });
  expect(parseInstallerData(Buffer.from('<a><contentIDs><contentID>4</contentID></contentIDs></a>'), 'Folder')).toEqual({ contentIds: ['4'], title: 'Folder', programs: [] });
  expect(parseInstallerData(Buffer.from(xml(['--x'], 'T')), 'x')).toBeNull();
  expect(parseInstallerData(Buffer.from('nonsense'), 'x')).toBeNull();
});

it('recognises programs by the files they have loaded', async () => {
  const add = async (pid: string, cmdline: string, maps: string) => {
    await mkdir(join(dir, 'proc', pid), { recursive: true });
    await writeFile(join(dir, 'proc', pid, 'cmdline'), cmdline);
    await writeFile(join(dir, 'proc', pid, 'maps'), maps);
  };
  const line = (path: string) => `1-2 r--p 0 0:1 5    ${path}\n`;
  await add('10', 'Play.exe', line(`${dir}/My Game/bin/Play.exe`).repeat(2) + line(`${dir}/My Game/a.dll`));
  await add('11', 'other.exe', line(`${dir}/My Game 2/x.exe`));
  await add('12', 'cat', line(`${dir}/My Game/y.exe`));
  await add('self', 'z.exe', line(`${dir}/My Game/z.exe`));
  expect(await programsIn(join(dir, 'My Game'), undefined, join(dir, 'proc'))).toEqual([{ pid: 10, file: 'bin/Play.exe' }]);
  expect(await programsIn(join(dir, 'My Game'), [11, 99], join(dir, 'proc'))).toEqual([]);
});

it('only accepts the same title from Steam', async () => {
  const asked: string[] = [];
  const ask = async (url: string) => {
    asked.push(url);
    return Response.json({ items: [{ id: 1, type: 'app', name: 'Dead Space™ 3' }, { id: 2, type: 'app', name: 'DEAD SPACE®' }] });
  };
  expect(await findOnSteam('Dead Space™', ask, 'https://s')).toBe('2');
  expect(asked[0]).toContain('term=dead+space&');
  expect(await findOnSteam('Dead', ask, 'https://s')).toBeNull();
  expect(await findOnSteam('™', ask)).toBeNull();
});
