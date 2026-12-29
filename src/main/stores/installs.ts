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
  addOns?: AddOnDriver;
}

/** Add-ons live in the folder of their game, and are listed in `installed` under their own id. */
export interface AddOnDriver {
  install(id: string, game: InstalledRecord, ctx: JobContext): Promise<void>;
  /** `verify`: check every file, because the recorded version cannot be trusted. */
  update(id: string, verify: boolean, ctx: JobContext): Promise<void>;
  uninstall(id: string): Promise<void>;
  /** Deletes what an interrupted download left in the game's folder. */
  discard(id: string, gameId: string, game: InstalledRecord): Promise<void>;
}

const partialsSchema = z.record(z.string(), z.object({
  path: z.string(),
  /** Set for an unfinished update: the version that was installed when it started. */
  from: z.string().optional(),
  /** Add-ons that are not complete yet. Only the first can have files. */
  addOns: z.array(z.string()).optional(),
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

  install(id: string, title: string, directory: string | undefined, addOns: readonly string[], ctx: JobContext): Promise<void> {
    return this.exclusive(async () => {
      const path = (await this.resumePath(id)) ?? (await this.newPath(id, title, directory));
      await mkdir(dirname(path), { recursive: true });
      // Resuming keeps the choice made at the start.
      const chosen = (await this.partials())[id]?.addOns ?? [...addOns];
      // Recorded before anything is written, so every folder we create can be found again.
      await this.savePartial(id, { path, ...(chosen.length > 0 && { addOns: chosen }) });
      await this.driver.install(id, dirname(path), basename(path), ctx);
      await this.finishAddOns(id, chosen, ctx);
    });
  }

  /** Adds to an installed game, after finishing what was interrupted. */
  installAddOns(id: string, addOns: readonly string[], ctx: JobContext): Promise<void> {
    return this.exclusive(async () => {
      await this.connected(id);
      const partial = (await this.partials())[id];
      if (partial && !partial.addOns) throw new AppError('conflict', 'Finish the update of this game first.');
      await this.finishAddOns(id, [...new Set([...(partial?.addOns ?? []), ...addOns])], ctx);
    });
  }

  uninstallAddOn(id: string, addOn: string): Promise<void> {
    return this.exclusive(async () => {
      await this.connected(id);
      if ((await this.partials())[id]) throw new AppError('conflict', 'Finish or delete the unfinished download first.');
      if (!this.driver.addOns || !(await this.driver.installed())[addOn]) throw new AppError('not-found', 'That add-on is not installed.');
      await this.driver.addOns.uninstall(addOn);
    });
  }

  /** The game cannot be played meanwhile: half an add-on can make it crash. */
  private async finishAddOns(id: string, queue: readonly string[], ctx: JobContext): Promise<void> {
    const driver = this.driver.addOns;
    for (const [i, addOn] of queue.entries()) {
      if (!driver) break;
      ctx.signal.throwIfAborted();
      const installed = await this.driver.installed();
      const game = installed[id]!;
      await this.savePartial(id, { path: game.install_path, addOns: queue.slice(i) });
      ctx.stage?.(queue.length > 1 ? `Add-on ${i + 1} of ${queue.length}` : 'Add-on');
      // On record although we never saw it finish.
      await (installed[addOn] ? driver.update(addOn, true, ctx) : driver.install(addOn, game, ctx));
    }
    ctx.stage?.(undefined);
    await this.savePartial(id, null);
  }

  /** Updates a game with its add-ons, or finishes an update that was interrupted. */
  update(id: string, addOns: readonly { id: string; outdated: boolean }[], ctx: JobContext): Promise<void> {
    return this.exclusive(async () => {
      const game = await this.connected(id);
      const partial = (await this.partials())[id];
      if (partial?.addOns) throw new AppError('conflict', 'Finish or delete the unfinished add-on first.');
      const before = partial?.from;
      const from = before ?? game.version;
      // Until this is cleared the game may be a mix of two versions, so it cannot be played.
      await this.savePartial(id, { path: game.install_path, from });
      await this.driver.update(id, { unfinished: before !== undefined, changed: game.version !== from }, ctx);
      // One that is up to date may still be damaged if the interruption was in the middle of it.
      const affected = addOns.filter(({ outdated }) => outdated || before !== undefined);
      for (const [i, addOn] of affected.entries()) {
        ctx.signal.throwIfAborted();
        ctx.stage?.(`Add-on ${i + 1} of ${affected.length}`);
        await this.driver.addOns?.update(addOn.id, !addOn.outdated, ctx);
      }
      ctx.stage?.(undefined);
      await this.savePartial(id, null);
    });
  }

  uninstall(id: string): Promise<void> {
    return this.exclusive(async () => {
      await this.connected(id);
      // Offline this can leave files behind, which is better than not being able to uninstall.
      await this.discardAddOn(id).catch(() => {});
      await this.driver.uninstall(id);
      await this.savePartial(id, null);
    });
  }

  /** Deletes unfinished add-ons and forgets the ones still to come. False if there are none. */
  private async discardAddOn(id: string): Promise<boolean> {
    const addOn = (await this.partials())[id]?.addOns?.[0];
    const installed = await this.driver.installed();
    const game = installed[id];
    if (!addOn || !game || !this.driver.addOns) return false;
    if (installed[addOn]) await this.driver.addOns.uninstall(addOn);
    else await this.driver.addOns.discard(addOn, id, game);
    await this.savePartial(id, null);
    return true;
  }

  /** Deletes an unfinished download. Only ever touches a folder that `install` created and recorded. */
  discard(id: string): Promise<void> {
    return this.exclusive(async () => {
      const path = (await this.partials())[id]?.path;
      if ((await this.driver.installed())[id]) await this.connected(id);
      if (await this.discardAddOn(id)) return;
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
