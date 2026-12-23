import { lstat, mkdir, readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { AppError } from '../../errors';
import { atomicWrite, isErrno, readIfExists, writeNew } from '../../runtime/fs';
import { EMPTY_SHORTCUTS } from './merge';

const KEEP_BACKUPS = 10;
const BACKUP_NAME = /^shortcuts\.\d{8}T\d{9}Z\.vdf$/;

export interface WriteOptions {
  file: string;
  /** Folder for this account's backups. */
  backupDir: string;
  isSteamRunning: () => Promise<boolean>;
  /** Produces the new content from the current content. */
  mutate: (current: Buffer) => Buffer;
  /** Runs after the backup and before the final checks, e.g. to record new ids in the ledger. */
  beforeCommit?: () => Promise<void>;
  now?: () => Date;
}

/**
 * Replaces shortcuts.vdf safely. Only for use while Steam is closed: Steam keeps the
 * list in memory and would overwrite our change (or we would overwrite its).
 */
export async function writeShortcuts(options: WriteOptions): Promise<{ changed: boolean; backup: string | null }> {
  const { file, backupDir, mutate } = options;
  await mkdir(backupDir, { recursive: true, mode: 0o700 });
  const release = await acquireLock(join(backupDir, '.lock'));
  try {
    await requireSteamClosed(options);
    const info = await lstat(file).catch((error: unknown) => {
      if (isErrno(error, 'ENOENT')) return null;
      throw error;
    });
    if (info && !info.isFile()) throw new AppError('bad-file', 'shortcuts.vdf is not a regular file.');

    const original = info ? await readFile(file) : null;
    const next = mutate(original ?? EMPTY_SHORTCUTS);
    if (original?.equals(next)) return { changed: false, backup: null };

    let backup: string | null = null;
    if (original) {
      const stamp = (options.now?.() ?? new Date()).toISOString().replace(/[-:.]/g, '');
      backup = join(backupDir, `shortcuts.${stamp}.vdf`);
      await writeNew(backup, original, 0o600);
      if (!(await readFile(backup)).equals(original)) throw new AppError('internal', 'The backup could not be verified.');
    }
    await options.beforeCommit?.();

    await atomicWrite(file, next, info ? info.mode & 0o777 : 0o644, async () => {
      await requireSteamClosed(options);
      const current = await readIfExists(file);
      const same = original ? current?.equals(original) : current === null;
      if (!same) throw new AppError('conflict', 'shortcuts.vdf changed while it was being updated. Nothing was written.', true);
    });
    if (!(await readFile(file)).equals(next)) {
      throw new AppError('internal', `shortcuts.vdf could not be verified after writing. Backup: ${backup ?? 'none'}`);
    }
    await pruneBackups(backupDir);
    return { changed: true, backup };
  } finally {
    await release();
  }
}

async function requireSteamClosed({ isSteamRunning }: WriteOptions): Promise<void> {
  if (await isSteamRunning()) {
    throw new AppError('steam-running', 'Steam is running, so its shortcut list cannot be edited directly.', true);
  }
}

async function acquireLock(path: string): Promise<() => Promise<void>> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await writeNew(path, String(process.pid), 0o600);
      return () => rm(path, { force: true });
    } catch (error) {
      if (!isErrno(error, 'EEXIST')) throw error;
      const pid = Number((await readIfExists(path))?.toString());
      if (!pid || isAlive(pid)) break;
      await rm(path, { force: true }); // left behind by a crash
    }
  }
  throw new AppError('conflict', 'Another shortcut update is in progress.', true);
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return !isErrno(error, 'ESRCH');
  }
}

async function pruneBackups(dir: string): Promise<void> {
  const backups = (await readdir(dir)).filter((name) => BACKUP_NAME.test(name)).sort();
  await Promise.all(backups.slice(0, -KEEP_BACKUPS).map((name) => rm(join(dir, name), { force: true })));
}
