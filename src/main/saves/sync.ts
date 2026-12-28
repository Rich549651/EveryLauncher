import { mkdir, readdir, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { Game, GameRef, SaveBackup, SaveChoice, SaveQuestion } from '../../shared/domain';
import { AppError } from '../errors';
import { atomicWrite, readIfExists } from '../runtime/fs';
import type { JobContext } from '../stores/adapter';
import { copyFiles, removeFiles, scan, type SaveFiles } from './files';
import type { SaveSource } from './source';

/** Of copies made after playing, and as many of saves that were replaced. */
const KEEP_BACKUPS = 5;
const BACKUP = /^(\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d\.\d{3}Z)-(played|device|cloud)$/;
type Origin = SaveBackup['origin'];

const stateSchema = z.object({
  account: z.string().optional(),
  /** Cloud versions and local files when both were last the same. */
  cloud: z.string().optional(),
  local: z.string().optional(),
  /** Files that came with the game when it was installed. They are not progress. */
  starter: z.string().optional(),
  /** Played since then, so there may be something to upload. */
  pending: z.boolean().optional(),
  /** `incoming` is complete and is replacing the local files. Holds the matching `cloud` value. */
  applying: z.string().optional(),
  /** The same for a backup. It still has to be uploaded, so the rest stays as it was. */
  restoring: z.boolean().optional(),
});
type State = z.infer<typeof stateSchema>;

/** Only the user can decide what happens to the saves. */
export class SaveQuestionError extends AppError {
  constructor(readonly question: SaveQuestion) {
    super('conflict', question.problem === 'conflict' ? 'Choose which saved game to keep.' : 'The newer cloud save could not be downloaded.', true);
  }
}

/**
 * Keeps saves in step with a store's cloud. Stores only move files between the cloud and a transfer
 * folder; everything that touches the real save folder happens here, after a backup.
 */
export class SaveSync {
  constructor(private readonly root: string) {}

  async mark(games: Game[]): Promise<Game[]> {
    return Promise.all(
      games.map(async (game) =>
        game.cloudSaves && game.installed && (await this.isPending(game.ref)) ? { ...game, cloudSaves: 'waiting' as const } : game,
      ),
    );
  }

  async isPending(ref: GameRef): Promise<boolean> {
    return (await this.readState(ref).catch(() => null))?.pending === true;
  }

  /** Fetches newer saves. Without a connection the game can still be played. */
  beforePlay(ref: GameRef, source: SaveSource, choice: SaveChoice | undefined, ctx: JobContext): Promise<void> {
    return source.exclusive(async () => {
      if (choice === 'skip') await this.recover(ref, source);
      else {
        await this.syncNow(ref, source, choice, ctx).catch((error: unknown) => {
          ctx.signal.throwIfAborted();
          if (error instanceof SaveQuestionError || !(error instanceof AppError && error.code === 'unavailable')) throw error;
        });
      }
      const state = await this.readState(ref);
      // What there is now, to go back to if this session goes wrong. Not being able to copy it is no reason not to play.
      const local = await scan(await source.folders(), source.matches);
      if (local.files.length > 0 && local.print !== state.starter) await this.keep(ref, local).catch(() => {});
      await this.writeState(ref, { ...state, pending: true });
    });
  }

  sync(ref: GameRef, source: SaveSource, choice: SaveChoice | undefined, ctx: JobContext): Promise<void> {
    return source.exclusive(() => this.syncNow(ref, source, choice, ctx));
  }

  /** Newest first, and each different save only once. */
  async backups(ref: GameRef, source: SaveSource): Promise<SaveBackup[]> {
    const { print: now } = await scan(await source.folders(), source.matches);
    const found = new Map<string, SaveBackup>();
    for (const id of (await this.backupNames(ref)).reverse()) {
      const { files, print, newest } = await scan(this.path(ref, 'backups', id), source.matches);
      if (files.length > 0 && !found.has(print)) found.set(print, { id, saved: newest, origin: BACKUP.exec(id)![2] as Origin, current: print === now });
    }
    return [...found.values()];
  }

  /** Goes back to a backup, here and in the cloud. Without a connection the cloud follows later. */
  restore(ref: GameRef, source: SaveSource, id: string, ctx: JobContext): Promise<void> {
    return source.exclusive(async () => {
      ctx.stage?.('Restoring your save');
      await this.recover(ref, source);
      if (!BACKUP.test(id)) throw new AppError('not-found', 'This backup no longer exists.');
      const backup = await scan(this.path(ref, 'backups', id), source.matches);
      if (backup.files.length === 0) throw new AppError('not-found', 'This backup no longer exists.');
      const folders = await source.folders();
      if (!backup.files.every(({ path }) => Object.keys(folders).some((name) => name === '' || path.startsWith(`${name}/`)))) {
        throw new AppError('unavailable', 'This backup does not fit the installed version of the game.');
      }
      const local = await scan(folders, source.matches);
      if (local.print !== backup.print) {
        if (local.files.length === 0) await source.prepare(ctx.signal);
        // Copied first, because the next backup can push this one out.
        const incoming = this.path(ref, 'incoming');
        await rm(incoming, { recursive: true, force: true });
        await copyFiles(backup, incoming);
        if ((await scan(incoming)).print !== backup.print) throw new AppError('internal', 'The backup could not be read, so nothing was changed.', true);
        if (local.files.length > 0) await this.backUp(ref, local, 'device');
        ctx.signal.throwIfAborted();
        await this.writeState(ref, { ...(await this.readState(ref)), restoring: true });
        await this.recover(ref, source);
      }
      await this.syncNow(ref, source, undefined, ctx).catch((error: unknown) => {
        ctx.signal.throwIfAborted();
        if (error instanceof SaveQuestionError || !(error instanceof AppError && error.code === 'unavailable')) throw error;
      });
    });
  }

  /** For games that keep saves among their own files: nothing may be lost with them. */
  async beforeUninstall(ref: GameRef, source: SaveSource, ctx: JobContext): Promise<void> {
    if (!source.removedWithGame) return;
    if ((await scan(await source.folders(), source.matches)).files.length > 0) await this.sync(ref, source, undefined, ctx);
  }

  /** After installing a game that keeps saves among its own files, and may come with some. */
  async afterInstall(ref: GameRef, source: SaveSource): Promise<void> {
    if (!source.removedWithGame) return;
    await source.exclusive(async () => {
      const { print: starter } = await scan(await source.folders(), source.matches);
      await this.writeState(ref, { ...(await this.readState(ref)), cloud: undefined, local: undefined, starter });
    });
  }

  /** An update can put the files that came with the game over the saves, so put those back. */
  async duringUpdate(ref: GameRef, source: SaveSource, update: () => Promise<void>): Promise<void> {
    const local = source.removedWithGame ? await scan(await source.folders(), source.matches) : undefined;
    if (!local?.files.length) return update();
    const backup = await this.backUp(ref, local, 'device');
    try {
      await update();
    } finally {
      await copyFiles(await scan(backup), await source.folders());
    }
  }

  private async syncNow(ref: GameRef, source: SaveSource, choice: SaveChoice | undefined, ctx: JobContext): Promise<void> {
    ctx.stage?.('Checking cloud saves');
    await this.recover(ref, source);
    const { signal } = ctx;
    const saved = await this.readState(ref);
    const last = saved.cloud !== undefined && saved.account === source.account ? saved : undefined;
    const local = await scan(await source.folders(), source.matches);
    const hasLocal = local.files.length > 0 && (last !== undefined || local.print !== saved.starter);
    // Another copy is only a convenience, so it never keeps a save from being synced.
    if (hasLocal && local.print !== saved.local) await this.keep(ref, local).catch(() => {});
    const versions = await source.versions(signal);
    const cloud = token(versions);
    const upload = () => this.upload(ref, source, local, versions, ctx);
    const settle = () => this.settle(ref, source, cloud, local.print);

    if (versions.length === 0) {
      if (!hasLocal || (last?.cloud === cloud && last.local === local.print)) return settle();
      const otherAccount = saved.account !== undefined && saved.account !== source.account;
      if (otherAccount && choice !== 'device') throw new SaveQuestionError({ problem: 'conflict', device: local.newest });
      return upload();
    }
    if (last?.cloud === cloud && hasLocal) return last.local === local.print ? settle() : upload();

    // The cloud changed, or we have not seen it before: compare what is really in it.
    ctx.stage?.('Downloading cloud saves');
    const transfer = await this.emptyTransfer(ref);
    let remote: SaveFiles;
    try {
      await source.download(transfer, signal);
      remote = await scan(transfer, source.matches);
      if (remote.files.length === 0) throw new AppError('unavailable', 'The cloud save is empty.', true);
    } catch (error) {
      signal.throwIfAborted();
      if (choice === 'device' && hasLocal) return upload();
      if (!(error instanceof AppError)) throw error;
      throw new SaveQuestionError({ problem: 'download', ...(hasLocal && { device: local.newest }) });
    }
    if (hasLocal) {
      if (remote.print === local.print) return settle();
      if (last && remote.print === last.local) return upload(); // only the list of versions changed
      if (choice === 'device') {
        await this.backUp(ref, remote, 'cloud');
        return upload();
      }
      if (choice !== 'cloud' && last?.local !== local.print) {
        throw new SaveQuestionError({ problem: 'conflict', device: local.newest, cloud: remote.newest });
      }
      await this.backUp(ref, local, 'device');
    } else {
      ctx.stage?.('Setting up Proton for your saves');
      await source.prepare(signal);
    }
    signal.throwIfAborted();
    // From here on an interruption is finished by `recover`.
    await rm(this.path(ref, 'incoming'), { recursive: true, force: true });
    await rename(transfer, this.path(ref, 'incoming'));
    await this.writeState(ref, { ...saved, account: source.account, applying: cloud });
    await this.recover(ref, source);
  }

  /** Replaces the local files with `incoming`, if that was started. Safe to repeat. */
  private async recover(ref: GameRef, source: SaveSource): Promise<void> {
    const state = await this.readState(ref);
    if (state.applying === undefined && !state.restoring) return;
    const incoming = await scan(this.path(ref, 'incoming'), source.matches);
    if (incoming.files.length === 0) {
      await this.writeState(ref, {}); // so that this is only reported once
      throw new AppError('bad-file', 'The new save is missing. Your earlier one is in Save backups.');
    }
    const folders = await source.folders();
    await removeFiles(await scan(folders, source.matches));
    await copyFiles(incoming, folders);
    const { restoring, ...before } = state;
    await this.writeState(ref, restoring ? { ...before, pending: true } : { account: state.account, cloud: state.applying, local: incoming.print });
    await rm(this.path(ref, 'incoming'), { recursive: true, force: true });
  }

  private async upload(ref: GameRef, source: SaveSource, local: SaveFiles, versions: string[], ctx: JobContext): Promise<void> {
    ctx.stage?.('Uploading saves');
    let transfer = await this.emptyTransfer(ref);
    await copyFiles(local, transfer);
    const uploaded = await source.upload(transfer, versions, ctx.signal);
    // Stores do not reliably report failed uploads, so fetch it back.
    transfer = await this.emptyTransfer(ref);
    await source.download(transfer, ctx.signal);
    if ((await scan(transfer)).print !== local.print) throw new AppError('unavailable', 'The upload could not be confirmed. It will be tried again.', true);
    await this.settle(ref, source, token(uploaded), local.print);
  }

  private async settle(ref: GameRef, source: SaveSource, cloud: string, local: string): Promise<void> {
    await this.writeState(ref, { account: source.account, cloud, local });
    await rm(this.path(ref, 'transfer'), { recursive: true, force: true });
  }

  private async backupNames(ref: GameRef): Promise<string[]> {
    return (await readdir(this.path(ref, 'backups')).catch(() => [])).filter((name) => BACKUP.test(name)).sort();
  }

  /** A copy to go back to, unless there already is one. */
  private async keep(ref: GameRef, local: SaveFiles): Promise<void> {
    for (const name of await this.backupNames(ref)) {
      if (name.endsWith('-played') && (await scan(this.path(ref, 'backups', name))).print === local.print) return;
    }
    await this.backUp(ref, local, 'played');
  }

  private async backUp(ref: GameRef, files: SaveFiles, origin: Origin): Promise<string> {
    const dir = this.path(ref, 'backups');
    const name = `${new Date().toISOString().replace(/:/g, '-')}-${origin}`;
    // Under another name until it is complete, so half a save is never offered.
    const unfinished = this.path(ref, 'unfinished');
    await rm(unfinished, { recursive: true, force: true });
    await copyFiles(files, unfinished);
    if ((await scan(unfinished)).print !== files.print) throw new AppError('internal', 'Your save could not be backed up, so nothing was changed.', true);
    await mkdir(dir, { recursive: true });
    await rename(unfinished, join(dir, name));
    const old = (await this.backupNames(ref)).filter((entry) => entry.endsWith('-played') === (origin === 'played')).slice(0, -KEEP_BACKUPS);
    for (const entry of old) await rm(join(dir, entry), { recursive: true, force: true });
    return join(dir, name);
  }

  private async emptyTransfer(ref: GameRef): Promise<string> {
    const dir = this.path(ref, 'transfer');
    await rm(dir, { recursive: true, force: true });
    await mkdir(dir, { recursive: true, mode: 0o700 });
    return dir;
  }

  private path(ref: GameRef, ...parts: string[]): string {
    return join(this.root, ref.store, ref.id, ...parts);
  }

  private async readState(ref: GameRef): Promise<State> {
    const raw = await readIfExists(this.path(ref, 'state.json'));
    if (!raw) return {};
    try {
      return stateSchema.parse(JSON.parse(raw.toString('utf8')));
    } catch {
      return {}; // not knowing leads to a question, never to a lost save
    }
  }

  private async writeState(ref: GameRef, state: State): Promise<void> {
    await atomicWrite(this.path(ref, 'state.json'), JSON.stringify(state));
  }
}

const token = (versions: string[]) => [...versions].sort().join(' ');
