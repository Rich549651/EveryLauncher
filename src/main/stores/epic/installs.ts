import { mkdir, rm, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { z } from 'zod';
import { AppError } from '../../errors';
import { atomicWrite, readIfExists } from '../../runtime/fs';
import type { JobContext } from '../adapter';
import type { InstalledRecords, Legendary } from './legendary';

const FOLDER = 'Epic';
const partialsSchema = z.record(z.string(), z.object({
  path: z.string(),
  /** Set for an unfinished update: the version that was installed when it started. */
  from: z.string().optional(),
}));
type Partials = z.infer<typeof partialsSchema>;

const exists = (path: string) => stat(path).then(() => true, () => false);

/** Installs and removes Epic games, and remembers unfinished downloads so they can be resumed or deleted. */
export class EpicInstalls {
  private busy = false;

  constructor(
    private readonly legendary: Legendary,
    private readonly partialsFile: string,
  ) {}

  async partials(): Promise<Partials> {
    const raw = await readIfExists(this.partialsFile);
    try {
      return raw ? partialsSchema.parse(JSON.parse(raw.toString('utf8'))) : {};
    } catch {
      throw new AppError('bad-file', "EveryLauncher's download records are damaged.");
    }
  }

  install(id: string, title: string, directory: string | undefined, ctx: JobContext): Promise<void> {
    return this.exclusive(async () => {
      const path = (await this.resumePath(id)) ?? (await this.newPath(id, title, directory));
      await mkdir(dirname(path), { recursive: true });
      // Recorded before anything is written, so every folder we create can be found again.
      await this.savePartial(id, { path });
      await this.legendary.install(id, dirname(path), basename(path), ctx);
      await this.savePartial(id, null);
    });
  }

  /** Updates a game, or finishes an update that was interrupted. */
  update(id: string, ctx: JobContext): Promise<void> {
    return this.exclusive(async () => {
      const game = await this.connected(id);
      const from = (await this.partials())[id]?.from ?? game.version;
      // Until this is cleared the game may be a mix of two versions, so it cannot be played.
      await this.savePartial(id, { path: game.install_path, from });
      // A different version is on record although we never saw the update finish: its downloader crashed.
      await this.legendary.update(id, game.version !== from, ctx);
      await this.savePartial(id, null);
    });
  }

  uninstall(id: string): Promise<void> {
    return this.exclusive(async () => {
      await this.connected(id);
      await this.legendary.uninstall(id);
      await this.savePartial(id, null);
    });
  }

  /** Deletes an unfinished download. Only ever touches a folder that `install` created and recorded. */
  discard(id: string): Promise<void> {
    return this.exclusive(async () => {
      const path = (await this.partials())[id]?.path;
      if (!path) throw new AppError('not-found', 'There is no unfinished download for that game.');
      if ((await this.legendary.installed())[id] || basename(dirname(path)) !== FOLDER) {
        throw new AppError('conflict', 'That folder is in use, so it was left alone.');
      }
      if (!(await exists(dirname(path)))) throw new AppError('unavailable', 'The drive with this download is not connected.', true);
      await rm(path, { recursive: true, force: true });
      await this.legendary.forgetDownload(id);
      await this.savePartial(id, null);
    });
  }

  private async connected(id: string): Promise<InstalledRecords[string]> {
    const game = (await this.legendary.installed())[id];
    if (!game) throw new AppError('not-found', 'That game is not installed.');
    if (await exists(dirname(game.install_path))) return game;
    throw new AppError('unavailable', 'The drive with this game is not connected.', true);
  }

  private async resumePath(id: string): Promise<string | null> {
    const path = (await this.partials())[id]?.path;
    if (!path) return null;
    if (await exists(dirname(path))) return path;
    throw new AppError('unavailable', 'The drive with this download is not connected.', true);
  }

  private async newPath(id: string, title: string, directory: string | undefined): Promise<string> {
    if (!directory) throw new AppError('invalid-request', 'Choose where to install the game.');
    const name = title.replace(/[^\p{L}\p{N} _'&()+-]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 80) || id;
    // Never install into a folder that already exists: its files are not ours.
    for (const folder of [name, `${name} (${id.slice(0, 8)})`]) {
      const path = join(directory, FOLDER, folder);
      if (!(await exists(path))) return path;
    }
    throw new AppError('conflict', `A folder for ${title} already exists there.`);
  }

  private async savePartial(id: string, partial: Partials[string] | null): Promise<void> {
    const partials = await this.partials();
    if (partial) partials[id] = partial;
    else delete partials[id];
    await atomicWrite(this.partialsFile, JSON.stringify(partials));
  }

  /** legendary can only change one game at a time. */
  private async exclusive<T>(work: () => Promise<T>): Promise<T> {
    if (this.busy) throw new AppError('conflict', 'Another Epic game is being installed or removed. Try again when it has finished.', true);
    this.busy = true;
    try {
      return await work();
    } finally {
      this.busy = false;
    }
  }
}
