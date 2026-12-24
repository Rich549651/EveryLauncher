import { mkdir, rm, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { z } from 'zod';
import { AppError } from '../errors';
import { atomicWrite, readIfExists } from '../runtime/fs';
import type { JobContext } from './adapter';

export interface InstalledRecord {
  install_path: string;
  install_size: number;
  version: string;
}

/** Downloads and removes one store's games. */
export interface InstallDriver {
  installed(): Promise<Record<string, InstalledRecord>>;
  /** Installs into the folder, or resumes there. */
  install(id: string, parent: string, folder: string, ctx: JobContext): Promise<void>;
  /** `unfinished`: an earlier try was interrupted. `changed`: the recorded version is not the one it started from. */
  update(id: string, state: { unfinished: boolean; changed: boolean }, ctx: JobContext): Promise<void>;
  uninstall(id: string): Promise<void>;
  /** Drops what the store's tool remembers about a download. */
  forgetDownload(id: string): Promise<void>;
}

const partialsSchema = z.record(z.string(), z.object({
  path: z.string(),
  /** Set for an unfinished update: the version that was installed when it started. */
  from: z.string().optional(),
}));
type Partials = z.infer<typeof partialsSchema>;

const exists = (path: string) => stat(path).then(() => true, () => false);

/** Installs and removes a store's games, and remembers unfinished downloads so they can be resumed or deleted. */
export class Installs {
  private busy = false;

  constructor(
    private readonly driver: InstallDriver,
    private readonly partialsFile: string,
    /** The store's folder, and its name in messages. */
    private readonly store: string,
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
      await this.driver.install(id, dirname(path), basename(path), ctx);
      await this.savePartial(id, null);
    });
  }

  /** Updates a game, or finishes an update that was interrupted. */
  update(id: string, ctx: JobContext): Promise<void> {
    return this.exclusive(async () => {
      const game = await this.connected(id);
      const before = (await this.partials())[id]?.from;
      const from = before ?? game.version;
      // Until this is cleared the game may be a mix of two versions, so it cannot be played.
      await this.savePartial(id, { path: game.install_path, from });
      await this.driver.update(id, { unfinished: before !== undefined, changed: game.version !== from }, ctx);
      await this.savePartial(id, null);
    });
  }

  uninstall(id: string): Promise<void> {
    return this.exclusive(async () => {
      await this.connected(id);
      await this.driver.uninstall(id);
      await this.savePartial(id, null);
    });
  }

  /** Deletes an unfinished download. Only ever touches a folder that `install` created and recorded. */
  discard(id: string): Promise<void> {
    return this.exclusive(async () => {
      const path = (await this.partials())[id]?.path;
      if (!path) throw new AppError('not-found', 'There is no unfinished download for that game.');
      if ((await this.driver.installed())[id] || basename(dirname(path)) !== this.store) {
        throw new AppError('conflict', 'That folder is in use, so it was left alone.');
      }
      if (!(await exists(dirname(path)))) throw new AppError('unavailable', 'The drive with this download is not connected.', true);
      await rm(path, { recursive: true, force: true });
      await this.driver.forgetDownload(id);
      await this.savePartial(id, null);
    });
  }

  private async connected(id: string): Promise<InstalledRecord> {
    const game = (await this.driver.installed())[id];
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
      const path = join(directory, this.store, folder);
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

  /** The stores' tools can only change one game at a time. */
  private async exclusive<T>(work: () => Promise<T>): Promise<T> {
    if (this.busy) throw new AppError('conflict', `Another ${this.store} game is being installed or removed. Try again when it has finished.`, true);
    this.busy = true;
    try {
      return await work();
    } finally {
      this.busy = false;
    }
  }
}
