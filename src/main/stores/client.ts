import { mkdir, open, rm } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Game, GameRef, StoreId } from '../../shared/domain';
import { AppError } from '../errors';
import { programsIn } from '../runtime/processes';
import type { MaximisableWindow } from '../runtime/game-mode';
import type { Proton } from '../runtime/proton';
import type { InstalledGame, JobContext, StoreAdapter } from './adapter';

const DOWNLOAD_TIMEOUT = 15 * 60_000;
/** Programs that come with a game to set it up. */
const GAME_SETUP = /^(__Installer|_CommonRedist|Support|Tools\/(VC_Redist|DirectX))\//i;

/** In ms. */
const TIMING = {
  poll: 2_000,
  /** The client restarts itself to update, and some games start in several steps. */
  clientGone: 15_000,
  /** The client uploads cloud saves after a game has closed. */
  gameGone: 30_000,
  /** The client installs components in the background when it first starts. */
  settled: 15_000,
  /** A game usually starts within 40 seconds. If not, the client is probably asking something. */
  asking: 60_000,
};

export interface ClientGame {
  id: string;
  title: string;
  installPath: string;
}

/** What is particular to one store's client. */
export interface ClientConfig<G extends ClientGame> {
  id: StoreId;
  name: string;
  clientName: string;
  /** As used in a sentence. */
  label: string;
  /** Inside the prefix. */
  folder: string;
  isSetUp(folder: string): Promise<boolean>;
  /** Tells the client's own windows from its services, and from games kept in the same folder. */
  isClient(file: string): boolean;
  installer: {
    url: string;
    install: readonly string[];
    repair: readonly string[];
    /** Set when the installer starts the client and never ends: true while that is still adding components. */
    busy?(file: string): boolean;
  };
  /** Windows paths and arguments. */
  open: readonly [string, ...string[]];
  play(game: G): readonly [string, ...string[]];
  findGames(prefix: string): Promise<G[]>;
  window?: MaximisableWindow;
}

export interface ClientOptions {
  proton: Proton;
  /** These clients can only be used with a mouse. */
  controls?: { useMouse(): Promise<void>; useGamepad(): Promise<void>; keepMaximised(window: MaximisableWindow, signal: AbortSignal): Promise<void> };
  /** Where the installer is kept while it runs. */
  downloads: string;
  installer?: string;
  timing?: typeof TIMING;
  programs?: typeof programsIn;
}

/**
 * A store's official Windows client in its own Proton prefix. It signs in, installs and updates by
 * itself; we set it up, open it, find what it installed and start games through it.
 */
export function createClientStore<G extends ClientGame>(config: ClientConfig<G>, { proton, controls, downloads, installer = config.installer.url, timing = TIMING, programs = programsIn }: ClientOptions): StoreAdapter {
  const { id: store, label, findGames } = config;
  const Label = label[0]!.toUpperCase() + label.slice(1);
  const prefix = proton.prefix(store, 'client');
  const client = join(prefix, config.folder);
  const unavailable = async () => {
    throw new AppError('unavailable', `Do this in ${label}.`);
  };
  const isSetUp = () => config.isSetUp(client);
  const clientPrograms = async () => (await programs(client)).map(({ file }) => file);
  const isOpen = (files: string[]) => files.some((file) => config.isClient(file));

  /** Resolves once `test` has been true without a break for some time. */
  async function steadily(test: () => Promise<boolean>, time: number, signal: AbortSignal): Promise<void> {
    for (let since: number | undefined; ; ) {
      if (await test()) since ??= Date.now();
      else since = undefined;
      if (since !== undefined && Date.now() - since >= time) return;
      await sleep(timing.poll, undefined, { signal });
    }
  }

  async function untilClosed(signal: AbortSignal): Promise<void> {
    let opened = false;
    await steadily(async () => {
      const open = isOpen(await clientPrograms());
      opened ||= open;
      return opened && !open;
    }, timing.clientGone, signal);
  }

  /** The client and its services open the game's program too, to check it or to show its icon. */
  async function gamePrograms(game: G, only?: readonly number[]): Promise<number[]> {
    const found = (await programs(game.installPath, only)).filter(({ file }) => !GAME_SETUP.test(file));
    if (found.length === 0) return [];
    const inside = `${relative(client, game.installPath)}/`;
    const own = new Set((await programs(client, found.map(({ pid }) => pid))).filter(({ file }) => !file.startsWith(inside)).map(({ pid }) => pid));
    return [...new Set(found.map(({ pid }) => pid))].filter((pid) => !own.has(pid));
  }

  async function untilPlayed(game: G, ctx: JobContext, signal: AbortSignal): Promise<void> {
    let playing: number[] = [];
    let played = false;
    const closed = async () => {
      // Looking through every program costs time, so it is not done during the game.
      if (playing.length > 0) playing = await gamePrograms(game, playing);
      if (playing.length === 0) playing = await gamePrograms(game);
      if (playing.length > 0) {
        if (!played) {
          ctx.stage?.(undefined);
          await controls?.useGamepad();
        }
        played = true;
      }
      return played && playing.length === 0;
    };
    const ended = new AbortController();
    const either = AbortSignal.any([signal, ended.signal]);
    const asking = setTimeout(() => {
      if (!played) void controls?.useMouse();
    }, timing.asking);
    try {
      // Without a game, it is over when the user closes the client.
      await Promise.race([steadily(closed, timing.gameGone, either), untilClosed(either).then(() => (played ? steadily(closed, 0, either) : undefined))]);
    } finally {
      clearTimeout(asking);
      ended.abort();
      await controls?.useGamepad();
    }
  }

  const openClient = ([exe, ...args]: readonly [string, ...string[]], installPath: string | undefined, until: (signal: AbortSignal) => Promise<void>, ctx: JobContext) =>
    proton.whileClosed(store, 'client', async () => {
      if (!(await isSetUp())) throw new AppError('unavailable', `Set up ${label} in Stores first.`);
      let seen = false;
      const watch = async (signal: AbortSignal) => {
        const look = async () => {
          while (!seen) {
            seen = isOpen(await clientPrograms());
            if (!seen) await sleep(timing.poll, undefined, { signal });
          }
        };
        await Promise.all([look(), until(signal)]);
      };
      await proton.runClient(store, exe, args, watch, ctx.signal, installPath);
      if (!seen) throw new AppError('unavailable', `${Label} could not be started. Try Repair in Stores.`, true);
    }, `Close ${label} first.`);

  async function download(file: string, ctx: JobContext): Promise<void> {
    await mkdir(downloads, { recursive: true, mode: 0o700 });
    const response = await fetch(installer, { signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(DOWNLOAD_TIMEOUT)]), redirect: 'error' });
    if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
    const total = Number(response.headers.get('content-length'));
    let [done, shown] = [0, 0];
    const output = await open(file, 'w', 0o600);
    try {
      for await (const chunk of response.body) {
        if (done === 0 && Buffer.from(chunk).toString('latin1', 0, 2) !== 'MZ') throw new Error('Not a program');
        await output.writeFile(chunk);
        done += chunk.length;
        const percent = total ? Math.floor((done / total) * 100) : 0;
        if (percent > shown) ctx.stage?.(`Downloading ${label} (${(shown = percent)}%)`);
      }
    } finally {
      await output.close();
    }
    if (done === 0 || (total && done !== total)) throw new Error('Incomplete');
  }

  async function runInstaller(args: readonly string[], ctx: JobContext): Promise<void> {
    await proton.whileClosed(store, 'client', async () => {
      const file = join(downloads, 'installer.exe');
      const { busy } = config.installer;
      let finished = !busy;
      try {
        ctx.stage?.(`Downloading ${label}`);
        await download(file, ctx).catch(() => {
          ctx.signal.throwIfAborted();
          throw new AppError('unavailable', `${Label} could not be downloaded. Check your connection.`, true);
        });
        ctx.stage?.(`Installing ${label}. This can take a few minutes`);
        await proton.runClient(store, file, args, async (signal) => {
          await steadily(async () => {
            const files = await clientPrograms();
            return busy !== undefined && isOpen(files) && !files.some(busy);
          }, timing.settled, signal);
          finished = true;
        }, ctx.signal);
      } finally {
        await rm(file, { force: true });
      }
      if (!finished || !(await isSetUp())) throw new AppError('unavailable', `${Label} could not be installed. Try again.`, true);
    }, `Close ${label} first.`);
  }

  const listed = ({ id, title }: G): InstalledGame => ({ ref: { store, id }, title, installed: true, cover: true });
  const list = async () => ((await isSetUp()) ? (await findGames(prefix)).map(listed) : []);

  return {
    id: store,
    name: config.name,
    clientName: config.clientName,
    demo: false,
    capabilities: { ownedLibrary: false, install: 'via-launcher', uninstall: 'via-launcher', progress: false },
    getStatus: async () => {
      if (!(await isSetUp())) return { state: 'needs-setup' };
      return (await findGames(prefix)).length > 0 ? { state: 'ready' } : { state: 'ready', message: `Open ${label} to sign in and install games` };
    },
    auth: { begin: unavailable, complete: unavailable, signOut: unavailable },
    getLibrary: (): Promise<Game[]> => list(),
    scanInstalled: list,
    install: unavailable,
    uninstall: unavailable,
    async launch(ref: GameRef, ctx) {
      const game = (await findGames(prefix)).find(({ id }) => id === ref.id);
      if (!game) throw new AppError('not-found', 'This game is no longer installed.');
      ctx.stage?.(`Starting through ${label}`);
      await openClient(config.play(game), game.installPath, (signal) => untilPlayed(game, ctx, signal), ctx);
      return { exitCode: null };
    },
    setup: {
      install: (ctx) => runInstaller(config.installer.install, ctx),
      repair: (ctx) => runInstaller(config.installer.repair, ctx),
      open: async (ctx) => {
        await controls?.useMouse();
        try {
          await openClient(config.open, undefined, async (signal) => {
            const closed = new AbortController();
            if (config.window) void controls?.keepMaximised(config.window, AbortSignal.any([signal, closed.signal]));
            await untilClosed(signal).finally(() => closed.abort());
          }, ctx);
        } finally {
          await controls?.useGamepad();
        }
      },
    },
  };
}
