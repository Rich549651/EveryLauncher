import { chmod, mkdir, rm, rmdir } from 'node:fs/promises';
import { dirname, join, normalize } from 'node:path';
import { z } from 'zod';
import type { InstallInfo } from '../../../shared/domain';
import { AppError } from '../../errors';
import { readIfExists } from '../../runtime/fs';
import type { Runner, RunOptions } from '../../runtime/spawn';
import type { JobContext } from '../adapter';

const TIMEOUT = 180_000;

const itemSchema = z.object({
  app_name: z.string(),
  app_title: z.string(),
  asset_infos: z.object({ Windows: z.object({ build_version: z.string() }).optional() }).catch({}),
});
const gameSchema = itemSchema.extend({
  dlcs: z.array(itemSchema).catch([]),
  // Artwork is optional, so anything unexpected there must not hide the game.
  metadata: z
    .object({
      keyImages: z.array(z.object({ type: z.string(), url: z.string() })).catch([]),
      customAttributes: z.record(z.string(), z.object({ value: z.string().optional() })).catch({}),
    })
    .catch({ keyImages: [], customAttributes: {} }),
});
export type LegendaryGame = z.infer<typeof gameSchema>;
const installedSchema = z.record(z.string(), z.object({ install_path: z.string().min(1), install_size: z.number(), version: z.string(), can_run_offline: z.boolean().optional(), save_path: z.string().nullish() }));
const filesSchema = z.array(z.object({ filename: z.string().min(1) }));
const infoSchema = z.object({ manifest: z.object({ disk_size: z.number(), download_size: z.number() }) });

const strings = z.array(z.string());
const launchSchema = z.object({
  game_directory: z.string().min(1),
  game_executable: z.string().min(1),
  working_directory: z.string().min(1),
  game_parameters: strings,
  user_parameters: strings,
  egl_parameters: strings,
  environment: z.record(z.string(), z.string()),
});
export type LaunchDetails = z.infer<typeof launchSchema>;

/** Thin wrapper around the legendary command line, with its own config folder. */
export class Legendary {
  constructor(
    private readonly configDir: string,
    private readonly tool: () => Promise<string>,
    private readonly run: Runner,
  ) {}

  /** Local check only: legendary clears this file when Epic rejects the stored sign-in. */
  async isSignedIn(): Promise<boolean> {
    return (await this.account()) !== null;
  }

  async account(): Promise<string | null> {
    const raw = await readIfExists(join(this.configDir, 'user.json'));
    try {
      return raw && z.object({ account_id: z.string().regex(/^\w+$/) }).parse(JSON.parse(raw.toString('utf8'))).account_id;
    } catch {
      return null;
    }
  }

  async prepare(): Promise<void> {
    await this.tool();
  }

  /** legendary exits with 0 even when sign-in fails, so check what it stored. */
  async signIn(code: string): Promise<boolean> {
    await this.exec(['auth', '--code', code]);
    return this.isSignedIn();
  }

  async signOut(): Promise<void> {
    await this.exec(['auth', '--delete']);
    if (await this.isSignedIn()) throw new AppError('internal', 'Epic sign-out did not complete.', true);
  }

  async list(): Promise<LegendaryGame[]> {
    const { code, stdout } = await this.exec(['list', '--platform', 'Windows', '--json']);
    if (code !== 0) {
      if (!(await this.isSignedIn())) throw new AppError('unavailable', 'Your Epic sign-in has expired. Sign in again.');
      throw new AppError('unavailable', 'Epic Games could not be reached.', true);
    }
    try {
      return z.array(gameSchema).parse(JSON.parse(stdout));
    } catch {
      throw new AppError('internal', 'Epic Games returned a list that could not be read.', true);
    }
  }

  async installInfo(id: string): Promise<InstallInfo> {
    const { code, stdout } = await this.exec(['info', id, '--platform', 'Windows', '--json']);
    try {
      if (code !== 0) throw new Error();
      const { manifest } = infoSchema.parse(JSON.parse(stdout));
      return { downloadBytes: manifest.download_size, installBytes: manifest.disk_size };
    } catch {
      throw new AppError('unavailable', "The game's size could not be loaded from Epic Games.", true);
    }
  }

  /** Read directly: the format is fixed by the pinned version, and starting legendary takes a second. */
  async installed(): Promise<z.infer<typeof installedSchema>> {
    const raw = await readIfExists(join(this.configDir, 'installed.json'));
    if (!raw?.length) return {};
    try {
      return installedSchema.parse(JSON.parse(raw.toString('utf8')));
    } catch {
      throw new AppError('bad-file', 'The list of installed Epic games could not be read.', true);
    }
  }

  async install(id: string, basePath: string, folder: string, ctx: JobContext): Promise<void> {
    const args = ['install', id, '--platform', 'Windows', '--base-path', basePath, '--game-folder', folder];
    const { finished, failure } = await this.download(args, ctx);
    const registered = id in (await this.installed());
    if (finished && registered) return; // even if cancelled at the last moment
    // If its downloader crashes, legendary still marks the game as installed. Undo that, keeping the files.
    if (registered) await this.exec(['-y', 'uninstall', id, '--keep-files']);
    ctx.signal.throwIfAborted();
    throw await failure();
  }

  /**
   * Updates in place. After a failure the game can have a mix of old and new files.
   * `repair` checks every file, for when legendary's own record cannot be trusted.
   */
  async update(id: string, repair: boolean, ctx: JobContext): Promise<void> {
    const { finished, failure } = await this.download(repair ? ['repair', id] : ['update', id, '--update-only'], ctx);
    if (finished) return;
    ctx.signal.throwIfAborted();
    throw await failure();
  }

  private async download(args: readonly string[], ctx: JobContext): Promise<{ finished: boolean; failure: () => Promise<AppError> }> {
    let finished = false;
    const { stdout } = await this.exec(['-y', ...args, '--skip-sdl', '--skip-dlcs'], {
      signal: ctx.signal,
      graceful: true,
      onLine: (line) => {
        const percent = /= Progress: ([\d.]+)%/.exec(line)?.[1];
        if (percent) ctx.progress(Number(percent) / 100);
        if (/All done! Download manager quitting|Download size is 0/.test(line)) finished = true;
      },
    });
    const failure = async () => {
      if (/Not enough available disk space/.test(stdout)) return new AppError('unavailable', 'There is not enough free space.', true);
      if (/via Uplay/.test(stdout)) return new AppError('unavailable', 'This game needs Ubisoft Connect, which is not supported yet.');
      if (!(await this.isSignedIn())) return new AppError('unavailable', 'Your Epic sign-in has expired. Sign in again.');
      return new AppError('unavailable', 'The download did not finish. Resume it to continue.', true);
    };
    return { finished, failure };
  }

  async uninstall(id: string): Promise<void> {
    await this.exec(['-y', 'uninstall', id]);
    if (id in (await this.installed())) throw new AppError('internal', 'The game could not be removed.', true);
  }

  /**
   * Deletes the files of an add-on whose download was interrupted. legendary only removes what it finished
   * installing, so this asks Epic which files it has. Files that also belong to the game are kept.
   */
  async discardAddOn(id: string, gameId: string, folder: string): Promise<void> {
    const [files, kept] = [await this.files(id, true), await this.files(gameId, false)];
    const game = new Set(kept.map((name) => name.toLowerCase()));
    const folders = new Set<string>();
    for (const name of files) {
      if (name.startsWith('../') || name === '..' || name === '.' || name.startsWith('/')) throw new AppError('bad-file', 'The add-on has an unsafe file name.');
      if (game.has(name.toLowerCase())) continue;
      await rm(join(folder, name), { force: true });
      for (let dir = dirname(name); dir !== '.'; dir = dirname(dir)) folders.add(dir);
    }
    // Deepest first. A folder with anything else in it stays.
    for (const dir of [...folders].sort((a, b) => b.length - a.length)) await rmdir(join(folder, dir)).catch(() => {});
    await this.forgetDownload(id);
  }

  /** `latest`: from Epic. Otherwise of the installed version. */
  private async files(id: string, latest: boolean): Promise<string[]> {
    const { code, stdout } = await this.exec(['list-files', id, '--json', ...(latest ? ['--platform', 'Windows'] : [])]);
    try {
      if (code !== 0) throw new Error();
      return filesSchema.parse(JSON.parse(stdout)).map(({ filename }) => normalize(filename.replace(/\\/g, '/')));
    } catch {
      throw new AppError('unavailable', 'Epic Games could not be reached to check which files to delete.', true);
    }
  }

  /**
   * How to start a game, including a one-time sign-in token: never log or store it.
   * We start the game ourselves because legendary exits at once, so it cannot say when the game closes.
   */
  async launchDetails(id: string, signal: AbortSignal): Promise<LaunchDetails> {
    const attempt = async (extra: string[]) => {
      const { code, stdout } = await this.exec(['launch', id, '--skip-version-check', '--no-wine', '--json', ...extra], {
        signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT)]),
      });
      try {
        return code === 0 ? launchSchema.parse(JSON.parse(stdout)) : null;
      } catch {
        return null;
      }
    };
    const online = await attempt([]);
    if (online) return online;
    signal.throwIfAborted();
    if (!(await this.isSignedIn())) throw new AppError('unavailable', 'Your Epic sign-in has expired. Sign in again.');
    if (!(await this.installed())[id]?.can_run_offline) {
      throw new AppError('unavailable', 'Epic Games could not be reached, and this game cannot be played offline.', true);
    }
    const offline = await attempt(['--offline']);
    if (!offline) throw new AppError('unavailable', 'Epic Games support could not start this game.', true);
    return offline;
  }

  /** Names of the saves in the cloud. */
  async cloudSaves(id: string, signal: AbortSignal): Promise<string[]> {
    const { code, stdout } = await this.exec(['list-saves', id], { signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT)]) });
    signal.throwIfAborted();
    if (code !== 0 || !stdout.includes('Save games:')) throw new AppError('unavailable', 'Cloud saves could not be reached.', true);
    return [...stdout.matchAll(/^ \+ (\S+)\.manifest$/gm)].map((match) => match[1]!);
  }

  /**
   * Moves the newest save between the cloud and `dir`. Never the game's own folder: legendary
   * deletes what is there before downloading, and ignores most errors.
   */
  async transferSave(id: string, direction: 'upload' | 'download', dir: string, signal: AbortSignal): Promise<void> {
    const args = direction === 'upload' ? ['--skip-download', '--force-upload', '--disable-filters'] : ['--skip-upload', '--force-download'];
    // Setting the folder fails while another game installs, so only do it when needed.
    if ((await this.installed())[id]?.save_path !== dir) args.push('--save-path', dir);
    const lines: string[] = [];
    const { code } = await this.exec(['-y', 'sync-saves', id, ...args], {
      signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT)]),
      onLine: (line) => lines.push(line),
    });
    signal.throwIfAborted();
    const finished = lines.some((line) => /Finished uploading savegame|Successfully completed savegame download/.test(line));
    if (code !== 0 || !finished || lines.some((line) => /\b(ERROR|CRITICAL|FATAL)\b|may be incomplete/.test(line))) {
      throw new AppError('unavailable', direction === 'upload' ? 'The save could not be uploaded.' : 'The cloud save could not be downloaded.', true);
    }
  }

  /** Drops legendary's resume data for an unfinished download. */
  async forgetDownload(id: string): Promise<void> {
    await rm(join(this.configDir, 'tmp', `${id}.resume`), { force: true });
  }

  private async exec(args: readonly string[], options: RunOptions = {}) {
    // legendary writes its token file with default permissions, so keep the folder private.
    await mkdir(this.configDir, { recursive: true, mode: 0o700 });
    await chmod(this.configDir, 0o700);
    const tool = await this.tool();
    try {
      return await this.run(tool, args, {
        env: { LEGENDARY_CONFIG_PATH: this.configDir },
        signal: AbortSignal.timeout(TIMEOUT),
        ...options,
      });
    } catch {
      throw new AppError('unavailable', 'The Epic Games helper could not run.', true);
    }
  }
}
