import { mkdir, readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Game, GameRef } from '../../../shared/domain';
import { AppError } from '../../errors';
import { atomicWrite } from '../../runtime/fs';
import { isRunning, programsIn } from '../../runtime/processes';
import type { MaximisableWindow } from '../../runtime/game-mode';
import type { Proton } from '../../runtime/proton';
import type { InstalledGame, JobContext, StoreAdapter } from '../adapter';
import { findGames, type EaGame } from './games';

/** EA replaces this file with every release, so it cannot be pinned. It only ever comes from EA, over HTTPS. */
export const EA_INSTALLER = 'https://origin-a.akamaihd.net/EA-Desktop-Client-Download/installer-releases/EAappInstaller.exe';
const CLIENT = 'drive_c/Program Files/Electronic Arts/EA Desktop';
/** Wine keeps this folder as a link that Linux cannot follow, so it is only used as a Windows path. */
const PROGRAMS = 'C:\\Program Files\\Electronic Arts\\EA Desktop\\EA Desktop';
const MAIN_WINDOW: MaximisableWindow = { title: 'EA', minWidth: 900, button: { right: 60, top: 20 } };
const DOWNLOAD_TIMEOUT = 120_000;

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

export interface EaOptions {
  proton: Proton;
  /** The client can only be used with a mouse. */
  controls?: { useMouse(): Promise<void>; useGamepad(): Promise<void>; keepMaximised(window: MaximisableWindow, signal: AbortSignal): Promise<void> };
  /** Where the installer is kept while it runs. */
  downloads: string;
  installer?: string;
  timing?: typeof TIMING;
  programs?: typeof programsIn;
  running?: typeof isRunning;
}

/**
 * The official EA App in its own Proton prefix. It signs in, installs and updates by itself; we set
 * it up, open it, find what it installed and start games through it.
 */
export function createEaStore({ proton, controls, downloads, installer = EA_INSTALLER, timing = TIMING, programs = programsIn, running = isRunning }: EaOptions): StoreAdapter {
  const prefix = proton.prefix('ea', 'client');
  const client = join(prefix, CLIENT);
  const unavailable = async () => {
    throw new AppError('unavailable', 'Do this in the EA App.');
  };

  /** Each version is in a folder of its own. */
  const isSetUp = async () => {
    const versions = await readdir(client).catch(() => []);
    const found = await Promise.all(versions.map((name) => stat(join(client, name, 'EA Desktop/EADesktop.exe')).then(() => true, () => false)));
    return found.includes(true);
  };
  const clientPrograms = async () => (await programs(client)).map(({ file }) => file);
  const isOpen = (files: string[]) => files.some((file) => !/EABackgroundService\.exe$/i.test(file));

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

  async function untilPlayed(game: EaGame, ctx: JobContext, signal: AbortSignal): Promise<void> {
    let playing: number[] = [];
    let played = false;
    const closed = async () => {
      playing = (await Promise.all(playing.map(async (pid) => ((await running(pid)) ? [pid] : [])))).flat();
      // Looking through every program costs time, so it is not done during the game.
      if (playing.length === 0) playing = (await programs(game.installPath)).filter(({ file }) => !/^__Installer\//i.test(file)).map(({ pid }) => pid);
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
    proton.whileClosed('ea', 'client', async () => {
      if (!(await isSetUp())) throw new AppError('unavailable', 'Set up the EA App in Stores first.');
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
      await proton.runClient('ea', exe, args, watch, ctx.signal, installPath);
      if (!seen) throw new AppError('unavailable', 'The EA App could not be started. Try Repair in Stores.', true);
    }, 'Close the EA App first.');

  async function runInstaller(args: readonly string[], ctx: JobContext): Promise<void> {
    await proton.whileClosed('ea', 'client', async () => {
      const file = join(downloads, 'EAappInstaller.exe');
      ctx.stage?.('Downloading the EA App');
      await mkdir(downloads, { recursive: true, mode: 0o700 });
      try {
        const response = await fetch(installer, { signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(DOWNLOAD_TIMEOUT)]), redirect: 'error' });
        const data = Buffer.from(await response.arrayBuffer());
        if (!response.ok || data.toString('latin1', 0, 2) !== 'MZ') throw new Error(`HTTP ${response.status}`);
        await atomicWrite(file, data);
      } catch {
        ctx.signal.throwIfAborted();
        throw new AppError('unavailable', 'The EA App could not be downloaded. Check your connection.', true);
      }
      ctx.stage?.('Installing the EA App. This can take a few minutes');
      let finished = false;
      try {
        // The client starts when the installer is done, and then adds its components.
        await proton.runClient('ea', file, [...args, '/quiet', '/norestart'], async (signal) => {
          await steadily(async () => {
            const open = await clientPrograms();
            return isOpen(open) && !open.some((name) => /^VC\//i.test(name));
          }, timing.settled, signal);
          finished = true;
        }, ctx.signal);
      } finally {
        await rm(file, { force: true });
      }
      if (!finished || !(await isSetUp())) throw new AppError('unavailable', 'The EA App could not be installed. Try again.', true);
    }, 'Close the EA App first.');
  }

  const listed = ({ id, title }: EaGame): InstalledGame => ({ ref: { store: 'ea', id }, title, installed: true, cover: true });
  const list = async () => ((await isSetUp()) ? (await findGames(prefix)).map(listed) : []);

  return {
    id: 'ea',
    name: 'EA',
    clientName: 'EA App',
    demo: false,
    capabilities: { ownedLibrary: false, install: 'via-launcher', uninstall: 'via-launcher', progress: false },
    getStatus: async () => {
      if (!(await isSetUp())) return { state: 'needs-setup' };
      return (await findGames(prefix)).length > 0 ? { state: 'ready' } : { state: 'ready', message: 'Open the EA App to sign in and install games' };
    },
    auth: { begin: unavailable, complete: unavailable, signOut: unavailable },
    getLibrary: (): Promise<Game[]> => list(),
    scanInstalled: list,
    install: unavailable,
    uninstall: unavailable,
    async launch(ref: GameRef, ctx) {
      const game = (await findGames(prefix)).find(({ id }) => id === ref.id);
      if (!game) throw new AppError('not-found', 'This game is no longer installed.');
      ctx.stage?.('Starting through the EA App');
      await openClient([`${PROGRAMS}\\EALauncher.exe`, `origin2://game/launch?offerIds=${game.contentIds.join(',')}&autoDownload=1`], game.installPath, (signal) => untilPlayed(game, ctx, signal), ctx);
      return { exitCode: null };
    },
    setup: {
      install: (ctx) => runInstaller([], ctx),
      repair: (ctx) => runInstaller(['/repair'], ctx),
      open: async (ctx) => {
        await controls?.useMouse();
        try {
          await openClient([`${PROGRAMS}\\EADesktop.exe`], undefined, async (signal) => {
            const closed = new AbortController();
            void controls?.keepMaximised(MAIN_WINDOW, AbortSignal.any([signal, closed.signal]));
            await untilClosed(signal).finally(() => closed.abort());
          }, ctx);
        } finally {
          await controls?.useGamepad();
        }
      },
    },
  };
}
