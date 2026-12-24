import { chmod, mkdir, rm, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { z } from 'zod';
import type { InstallInfo } from '../../../shared/domain';
import { AppError } from '../../errors';
import { atomicWrite, readIfExists } from '../../runtime/fs';
import type { Proton } from '../../runtime/proton';
import type { Runner, RunOptions } from '../../runtime/spawn';
import type { JobContext } from '../adapter';
import type { GogApi, GogBuild, GogToken } from './api';
import { setUpGame } from './setup';

const TIMEOUT = 120_000;
/** GOG Galaxy's public client, under which gogdl stores the user's sign-in. */
export const GOG_CLIENT = '46899977096215655';

const tokenSchema = z.object({ access_token: z.string().min(1), user_id: z.string().regex(/^\w+$/) });
const accountSchema = z.object({ [GOG_CLIENT]: z.object({ user_id: z.string().regex(/^\w+$/), refresh_token: z.string().min(1) }) });
const installedSchema = z.record(z.string(), z.object({
  install_path: z.string().min(1),
  install_size: z.number(),
  version: z.string(),
  language: z.string(),
}));
type Installed = z.infer<typeof installedSchema>;
const sizeSchema = z.object({ download_size: z.number(), disk_size: z.number() });
const infoSchema = z.object({ size: z.record(z.string(), sizeSchema), languages: z.array(z.string()) });

/** Thin wrapper around the gogdl command line, plus a record of what we installed, which gogdl does not keep. */
export class Gogdl {
  constructor(
    private readonly dir: string,
    private readonly installedFile: string,
    private readonly api: GogApi,
    private readonly proton: Proton,
    private readonly tool: () => Promise<string>,
    private readonly run: Runner,
  ) {}

  async prepare(): Promise<void> {
    await this.tool();
  }

  async account(): Promise<string | null> {
    const raw = await readIfExists(this.authFile);
    try {
      return raw && accountSchema.parse(JSON.parse(raw.toString('utf8')))[GOG_CLIENT]!.user_id;
    } catch {
      return null;
    }
  }

  /** gogdl exits with 0 even when sign-in fails, so check what it stored. */
  async signIn(code: string): Promise<boolean> {
    await this.exec(['auth', '--code', code]);
    return (await this.account()) !== null;
  }

  async signOut(): Promise<void> {
    await rm(this.authFile, { force: true });
  }

  /** A current token, for the user's account or for one game's cloud saves. Never log it. */
  async token(game?: { clientId: string; clientSecret: string }): Promise<GogToken> {
    if ((await this.account()) === null) throw new AppError('unavailable', 'Sign in to GOG first.');
    let unreachable = false;
    const { stdout } = await this.exec(['auth', ...(game ? ['--client-id', game.clientId, '--client-secret', game.clientSecret] : [])], {
      onLine: (line) => (unreachable ||= line.includes('Failed to refresh credentials')),
    });
    try {
      return tokenSchema.parse(JSON.parse(stdout));
    } catch {
      throw unreachable
        ? new AppError('unavailable', 'GOG could not be reached.', true)
        : new AppError('unavailable', 'Your GOG sign-in has expired. Sign out of GOG, then sign in again.');
    }
  }

  async installed(): Promise<Installed> {
    const raw = await readIfExists(this.installedFile);
    if (!raw) return {};
    try {
      return installedSchema.parse(JSON.parse(raw.toString('utf8')));
    } catch {
      throw new AppError('bad-file', 'The list of installed GOG games could not be read.');
    }
  }

  async installInfo(id: string): Promise<InstallInfo> {
    const { downloadBytes, installBytes } = await this.info(id);
    return { downloadBytes, installBytes };
  }

  async install(id: string, parent: string, folder: string, ctx: JobContext): Promise<void> {
    const path = join(parent, folder);
    const [build, { language, installBytes }] = await Promise.all([this.api.latestBuild(id), this.info(id)]);
    // gogdl compares with the last version it knows, and would download nothing for a game that was removed.
    if (!(await stat(path).catch(() => null))) await this.forgetDownload(id);
    await this.download('update', id, path, language, build.build_id, ctx);
    await this.setUp(id, path, language, build, ctx);
    await this.record(id, { install_path: path, install_size: installBytes, version: build.build_id, language });
  }

  async update(id: string, { unfinished }: { unfinished: boolean }, ctx: JobContext): Promise<void> {
    const game = (await this.installed())[id]!;
    const [build, { installBytes }] = await Promise.all([this.api.latestBuild(id), this.info(id)]);
    await this.download('update', id, game.install_path, game.language, build.build_id, ctx);
    // After an interruption, check every file rather than trust what was left behind.
    if (unfinished) await this.download('repair', id, game.install_path, game.language, build.build_id, ctx);
    await this.setUp(id, game.install_path, game.language, build, ctx);
    await this.record(id, { ...game, version: build.build_id, install_size: installBytes });
  }

  async uninstall(id: string): Promise<void> {
    const path = (await this.installed())[id]?.install_path;
    if (!path || basename(dirname(path)) !== 'GOG') throw new AppError('conflict', 'That folder was not created by EveryLauncher, so it was left alone.');
    await rm(path, { recursive: true, force: true });
    await this.forgetDownload(id);
    await this.record(id, null);
  }

  async forgetDownload(id: string): Promise<void> {
    await rm(join(this.dir, 'heroic_gogdl/manifests', id), { force: true });
  }

  private async setUp(id: string, path: string, language: string, build: GogBuild, ctx: JobContext): Promise<void> {
    ctx.stage?.('Setting up the game');
    const manifest = await this.api.manifest(id, build);
    await setUpGame(this.proton, () => this.interpreter(ctx.signal), { id, path, language, version: build.build_id, manifest }, ctx.signal);
    ctx.stage?.(undefined);
  }

  /** GOG's own setup tool, which it distributes like a game. */
  private async interpreter(signal: AbortSignal): Promise<string> {
    const dir = join(this.dir, 'redist');
    const path = join(dir, '__redist/ISI/scriptinterpreter.exe');
    const ready = () => stat(path).then(() => true, () => false);
    if (await ready()) return path;
    const { code } = await this.exec(['redist', '--ids', 'ISI', '--path', dir], { signal, graceful: 'leader' });
    signal.throwIfAborted();
    if (code !== 0 || !(await ready())) throw new AppError('unavailable', "GOG's setup tool could not be downloaded.", true);
    return path;
  }

  private get authFile(): string {
    return join(this.dir, 'auth.json');
  }

  private async info(id: string): Promise<InstallInfo & { language: string }> {
    const { code, stdout } = await this.exec(['info', id, '--platform', 'windows', '--skip-dlcs']);
    try {
      if (code !== 0) throw new Error();
      const { size, languages } = infoSchema.parse(JSON.parse(stdout));
      const language = languages.find((l) => l === 'en-US') ?? languages.find((l) => l.startsWith('en')) ?? languages[0] ?? 'en-US';
      const parts = [size['*'], size[language]].filter((part) => part !== undefined);
      return {
        language,
        downloadBytes: parts.reduce((sum, part) => sum + part.download_size, 0),
        installBytes: parts.reduce((sum, part) => sum + part.disk_size, 0),
      };
    } catch {
      throw new AppError('unavailable', "The game's size could not be loaded from GOG.", true);
    }
  }

  private async download(command: 'update' | 'repair', id: string, path: string, language: string, build: string, ctx: JobContext): Promise<void> {
    const args = [command, id, '--platform', 'windows', '--path', path, '--lang', language, '--build', build, '--skip-dlcs'];
    const { code, stdout } = await this.exec(args, {
      signal: ctx.signal,
      graceful: 'leader', // it stops its own workers, and saves its progress while doing so
      onLine: (line) => {
        const percent = /= Progress: ([\d.]+)/.exec(line)?.[1];
        if (percent) ctx.progress(Number(percent) / 100);
      },
    });
    ctx.signal.throwIfAborted();
    if (code === 0) return;
    if (/Not enough disk space/.test(stdout)) throw new AppError('unavailable', 'There is not enough free space.', true);
    throw new AppError('unavailable', 'The download did not finish. Resume it to continue.', true);
  }

  private async record(id: string, game: Installed[string] | null): Promise<void> {
    const games = await this.installed();
    if (game) games[id] = game;
    else delete games[id];
    await atomicWrite(this.installedFile, JSON.stringify(games));
  }

  private async exec(args: readonly string[], options: RunOptions = {}) {
    // gogdl writes its token file with default permissions, so keep the folder private.
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    await chmod(this.dir, 0o700);
    const tool = await this.tool();
    try {
      return await this.run(tool, ['--auth-config-path', this.authFile, ...args], {
        env: { GOGDL_CONFIG_PATH: this.dir },
        signal: AbortSignal.timeout(TIMEOUT),
        ...options,
      });
    } catch {
      throw new AppError('unavailable', 'The GOG helper could not run.', true);
    }
  }
}
