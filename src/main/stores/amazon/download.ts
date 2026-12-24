import { createHash, type Hash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, open, rename, rm, stat, statfs } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { AppError } from '../../errors';
import { isErrno } from '../../runtime/fs';
import type { JobContext } from '../adapter';

const AT_ONCE = 6;
const TRIES = 4;
const STALLED = 60_000;
const PART = '.everylauncher-part';

export interface RemoteFile {
  path: string;
  size: number;
  /** SHA-256 */
  hash: string;
}
/** Where the files are. Addresses expire, so `renew` replaces the one that was refused. */
export interface Source {
  url(file: RemoteFile): string;
  renew(refused: string): Promise<void>;
}

const sizeOf = (path: string) => stat(path).then((s) => (s.isFile() ? s.size : 0), () => 0);
const feed = async (hash: Hash, path: string, signal: AbortSignal) => {
  for await (const chunk of createReadStream(path, { signal })) hash.update(chunk as Buffer);
};

async function isComplete(path: string, { size, hash }: RemoteFile, signal: AbortSignal): Promise<boolean> {
  const found = await stat(path).catch(() => null);
  if (!found?.isFile() || found.size !== size) return false;
  const actual = createHash('sha256');
  await feed(actual, path, signal);
  return actual.digest('hex') === hash;
}

async function eachAtOnce<T>(items: readonly T[], work: (item: T) => Promise<void>): Promise<void> {
  const queue = items.values(); // shared, so every worker takes the next one
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    for (const item of queue) await work(item);
  }));
}

/**
 * Makes these files exist with exactly this content. What is there already is kept, including the
 * start of a file that was interrupted.
 */
export async function downloadFiles(root: string, files: readonly RemoteFile[], source: Source, ctx: JobContext, get: typeof fetch = fetch): Promise<void> {
  const failed = new AbortController();
  const signal = AbortSignal.any([ctx.signal, failed.signal]);
  const total = files.reduce((sum, { size }) => sum + size, 0);
  let done = 0;
  const advance = (bytes: number) => {
    done += bytes;
    if (total > 0) ctx.progress(Math.min(1, done / total));
  };
  // One failure stops the others, and everything has settled before this returns.
  const all = async (items: readonly RemoteFile[], work: (file: RemoteFile) => Promise<void>) => {
    let first: unknown;
    await eachAtOnce(items, async (file) => {
      if (signal.aborted) return;
      try {
        await work(file);
      } catch (error) {
        first ??= error;
        failed.abort();
      }
    });
    ctx.signal.throwIfAborted();
    if (first) throw describe(first);
  };

  const missing: RemoteFile[] = [];
  let needed = 0;
  await all(files, async (file) => {
    const path = join(root, file.path);
    if (await isComplete(path, file, signal)) return advance(file.size);
    missing.push(file);
    needed += file.size - (await sizeOf(path)) - (await sizeOf(path + PART));
  });
  if (missing.length === 0) return;
  // A file is only replaced once its new version is complete, so both exist for a while.
  const largest = missing.reduce((max, { size }) => Math.max(max, size), 0);
  const { bavail, bsize } = await statfs(root);
  if (Math.max(needed, 0) + largest > bavail * bsize && needed > 0) throw noSpace();
  await all(missing, (file) => fetchFile(join(root, file.path), file, source, signal, advance, get));
}

async function fetchFile(path: string, file: RemoteFile, source: Source, signal: AbortSignal, advance: (bytes: number) => void, get: typeof fetch): Promise<void> {
  const part = path + PART;
  await mkdir(dirname(path), { recursive: true });
  let counted = 0;
  const count = (have: number) => {
    advance(have - counted);
    counted = have;
  };
  let best = 0;
  for (let tries = 1; ; tries++) {
    try {
      await receive(part, file, source, signal, count, get);
      await rename(part, path);
      return;
    } catch (error) {
      if (signal.aborted || error instanceof AppError || isErrno(error, 'ENOSPC')) throw error;
      // On a poor connection, keep going for as long as it gets further.
      if (counted > best) tries = 0;
      best = Math.max(best, counted);
      if (tries >= TRIES) throw error;
      await sleep(1000 * 2 ** tries, undefined, { signal });
    }
  }
}

async function receive(part: string, file: RemoteFile, source: Source, signal: AbortSignal, count: (have: number) => void, get: typeof fetch): Promise<void> {
  let hash = createHash('sha256');
  let have = await sizeOf(part);
  if (have > file.size) have = 0;
  if (have > 0) await feed(hash, part, signal);
  count(have);
  const handle = await open(part, have > 0 ? 'r+' : 'w');
  const stalled = new AbortController();
  const timer = setTimeout(() => stalled.abort(), STALLED);
  try {
    if (have < file.size) {
      const url = source.url(file);
      const response = await get(url, { headers: have > 0 ? { range: `bytes=${have}-` } : {}, signal: AbortSignal.any([signal, stalled.signal]) });
      if (response.status === 401 || response.status === 403) {
        await response.body?.cancel();
        await source.renew(url);
        throw new Error('Address expired');
      }
      if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
      if (response.status !== 206) {
        // The server sends it from the start.
        hash = createHash('sha256');
        have = 0;
        await handle.truncate(0);
      }
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        timer.refresh();
        if (have + chunk.length > file.size) break;
        await handle.write(chunk, 0, chunk.length, have);
        hash.update(chunk);
        have += chunk.length;
        count(have);
      }
    }
  } finally {
    clearTimeout(timer);
    await handle.close();
  }
  if (have === file.size && hash.digest('hex') === file.hash) return;
  if (have === file.size) {
    await rm(part, { force: true });
    count(0);
  }
  throw new Error('Incomplete or damaged');
}

const noSpace = () => new AppError('unavailable', 'There is not enough free space.', true);

function describe(error: unknown): unknown {
  if (error instanceof AppError) return error;
  return isErrno(error, 'ENOSPC') ? noSpace() : new AppError('unavailable', 'The download did not finish. Resume it to continue.', true);
}
