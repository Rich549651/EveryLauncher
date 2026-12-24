import { mkdir, readdir, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { AppError } from '../errors';
import type { JobContext } from '../stores/adapter';
import { atomicWrite } from './fs';
import { acquireLock } from './lock';
import type { Runner } from './spawn';

/** Older versions lack fixes that current games and umu rely on. */
const OLDEST_MAJOR = 9;
const OLDEST_CLIENT_MAJOR = 11;
const QUICK_EXIT_MS = 20_000;
const LOG_LINES = 400;

export interface ProtonLaunch {
  /** Names the prefix and the log. Validated ids only. */
  store: string;
  id: string;
  exe: string;
  args: readonly string[];
  cwd: string;
  installPath: string;
  env?: Record<string, string>;
}

/** Runs Windows programs outside Steam through umu, each game with its own prefix. */
export class Proton {
  constructor(
    private readonly paths: { steamRoot: string; prefixes: string; logs: string },
    private readonly tool: () => Promise<string>,
    private readonly run: Runner,
    /** Called before a program that opens a window. */
    private readonly beforeWindow: () => Promise<void> = async () => {},
  ) {}

  /** Resolves when the program has closed. */
  async launch(program: ProtonLaunch, ctx: JobContext): Promise<number> {
    return this.locked(program.store, program.id, 'This game is already running.', () => this.runProgram(program, ctx));
  }

  /** For changing a game's files: refuses while it runs, and keeps it from starting meanwhile. */
  whileClosed<T>(store: string, id: string, work: () => Promise<T>, busy = 'Close the game first.'): Promise<T> {
    return this.locked(store, id, busy, work);
  }

  /** The game may also have been started from its Steam shortcut, in another process. */
  private async locked<T>(store: string, id: string, busy: string, work: () => Promise<T>): Promise<T> {
    const release = await acquireLock(join(this.paths.prefixes, store, `.${id}.lock`), busy);
    try {
      return await work();
    } finally {
      await release();
    }
  }

  /** Kept when a game is uninstalled, because it can hold saved games. */
  prefix(store: string, id: string): string {
    return join(this.paths.prefixes, store, id);
  }

  /** Creates the game's Windows folders without starting anything. Call it within `whileClosed`. */
  async prepare(store: string, id: string, signal: AbortSignal): Promise<void> {
    const ready = () => stat(join(this.prefix(store, id), 'user.reg')).then(() => true, () => false);
    if (await ready()) return;
    const [tool, proton] = await Promise.all([this.tool(), this.version()]);
    await this.run(tool, ['createprefix'], { env: this.environment(store, id, proton), signal, graceful: true, discardOutput: true });
    signal.throwIfAborted();
    if (!(await ready())) throw new AppError('unavailable', 'Proton could not be set up. Check your internet connection.', true);
  }

  /** Runs a helper program for a game and waits for it. Call it within `whileClosed`. */
  async runTool(store: string, id: string, exe: string, args: readonly string[], signal: AbortSignal): Promise<number> {
    const [tool, proton] = await Promise.all([this.tool(), this.version()]);
    const { code } = await this.run(tool, [exe, ...args], { env: this.environment(store, id, proton), cwd: dirname(exe), signal, graceful: true, discardOutput: true });
    return code;
  }

  /**
   * Runs a store's own Windows client until `until` resolves, then closes everything in its prefix:
   * these clients leave programs behind that never end. Call it within `whileClosed`.
   */
  async runClient(store: string, exe: string, args: readonly string[], until: (signal: AbortSignal) => Promise<void>, signal: AbortSignal, installPath?: string): Promise<void> {
    const [tool, proton] = await Promise.all([this.tool(), this.clientVersion()]);
    signal.throwIfAborted();
    await mkdir(this.prefix(store, 'client'), { recursive: true, mode: 0o700 });
    const done = new AbortController();
    const ended = new AbortController();
    let failure: unknown;
    const watching = until(ended.signal).then(
      () => done.abort(),
      (error: unknown) => {
        if (!ended.signal.aborted) failure = error;
        done.abort();
      },
    );
    const log = this.log();
    await this.beforeWindow();
    try {
      const { code } = await this.run(tool, [exe, ...args], {
        env: { ...this.environment(store, 'client', proton), ...(installPath && { STEAM_COMPAT_INSTALL_PATH: installPath }) },
        cwd: this.prefix(store, 'client'),
        signal: AbortSignal.any([signal, done.signal]),
        graceful: true,
        discardOutput: true,
        onLine: log.add,
      });
      await log.save(join(this.paths.logs, `${store}-client.log`), code);
    } finally {
      ended.abort();
      await watching;
    }
    signal.throwIfAborted();
    if (failure) throw failure;
    if (!done.signal.aborted) log.check();
  }

  /** Keeps the last lines of what a program reports. */
  private log() {
    const lines: string[] = [];
    return {
      add: (line: string) => {
        lines.push(line);
        if (lines.length > LOG_LINES) lines.shift();
      },
      save: (file: string, code: number) => atomicWrite(file, `${lines.join('\n')}\nexit code ${code}\n`).catch(() => {}),
      check: () => {
        if (lines.some((line) => line.includes('internet connection is required'))) {
          throw new AppError('unavailable', 'Connect to the internet once so Proton can be set up.', true);
        }
      },
    };
  }

  private environment(store: string, id: string, proton: string): Record<string, string> {
    return { GAMEID: 'umu-default', STORE: store === 'epic' ? 'egs' : store, WINEPREFIX: this.prefix(store, id), PROTONPATH: proton };
  }

  private async runProgram(program: ProtonLaunch, ctx: JobContext): Promise<number> {
    const { store, id } = program;
    const [tool, proton] = await Promise.all([this.tool(), this.version()]);
    ctx.signal.throwIfAborted();
    const log = this.log();
    await this.beforeWindow();
    const started = Date.now();
    const { code } = await this.run(tool, [program.exe, ...program.args], {
      env: { ...program.env, ...this.environment(store, id, proton), STEAM_COMPAT_INSTALL_PATH: program.installPath },
      cwd: program.cwd,
      signal: ctx.signal,
      graceful: true,
      discardOutput: true,
      onLine: log.add,
    });
    await log.save(join(this.paths.logs, `${store}-${id}.log`), code);
    ctx.signal.throwIfAborted();
    log.check();
    // Games often return an error code on a normal exit, so only a quick one counts as a failure.
    if (code !== 0 && Date.now() - started < QUICK_EXIT_MS) throw new AppError('unavailable', 'The game closed while it was starting.', true);
    return code;
  }

  /**
   * Store clients need Valve's Proton 11 or newer: the EA App's installer fails with GE-Proton10-25.
   * Without one, umu downloads the latest GE-Proton.
   */
  private async clientVersion(): Promise<string> {
    const dir = join(this.paths.steamRoot, 'steamapps/common');
    const released = (await readdir(dir).catch(() => []))
      .map((name) => ({ name, major: Number(/^Proton (\d+)\.\d+$/.exec(name)?.[1]) }))
      .filter(({ major }) => major >= OLDEST_CLIENT_MAJOR)
      .sort((a, b) => b.major - a.major);
    for (const name of [...released.map((p) => p.name), 'Proton - Experimental']) {
      if (await stat(join(dir, name, 'toolmanifest.vdf')).then(() => true, () => false)) return join(dir, name);
    }
    return 'GE-Proton';
  }

  /** The newest GE-Proton already installed, or the name that makes umu download the latest one. */
  private async version(): Promise<string> {
    const dir = join(this.paths.steamRoot, 'compatibilitytools.d');
    const found = (await readdir(dir).catch(() => []))
      .map((name) => ({ name, version: /^GE-Proton(\d+)-(\d+)$/.exec(name)?.slice(1).map(Number) }))
      .filter((p): p is { name: string; version: [number, number] } => p.version !== undefined && p.version[0]! >= OLDEST_MAJOR)
      .sort((a, b) => b.version[0] - a.version[0] || b.version[1] - a.version[1]);
    for (const { name } of found) {
      const path = join(dir, name);
      // A half-extracted or deleted version has no manifest.
      if (await stat(join(path, 'toolmanifest.vdf')).then(() => true, () => false)) return path;
    }
    return 'GE-Proton';
  }
}
