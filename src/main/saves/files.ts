import { createHash } from 'node:crypto';
import { copyFile, mkdir, readdir, readFile, rm, stat, utimes } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { isErrno } from '../runtime/fs';

export interface SaveFiles {
  dir: string;
  /** Relative paths, sorted. */
  files: string[];
  /** Same for two folders exactly when their files are the same. */
  print: string;
  /** When the newest file was changed, in ms. */
  newest: number;
}

export async function scan(dir: string, matches: (path: string) => boolean = () => true): Promise<SaveFiles> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true }).catch((error: unknown) => {
    if (isErrno(error, 'ENOENT')) return [];
    throw error;
  });
  const files = entries.filter((e) => e.isFile()).map((e) => relative(dir, join(e.parentPath, e.name))).filter(matches).sort();
  const hash = createHash('sha256');
  let newest = 0;
  for (const file of files) {
    const data = await readFile(join(dir, file));
    hash.update(`${JSON.stringify(file)} ${data.length}\n`).update(data);
    newest = Math.max(newest, (await stat(join(dir, file))).mtimeMs);
  }
  return { dir, files, print: hash.digest('hex'), newest };
}

/** Copies files with their dates, or all with the date `time` in ms. */
export async function copyFiles({ dir, files }: Pick<SaveFiles, 'dir' | 'files'>, target: string, time?: number): Promise<void> {
  await mkdir(target, { recursive: true, mode: 0o700 });
  for (const file of files) {
    const [from, to] = [join(dir, file), join(target, file)];
    await mkdir(dirname(to), { recursive: true });
    await copyFile(from, to);
    const date = new Date(time ?? (await stat(from)).mtimeMs);
    await utimes(to, date, date);
  }
}

export async function removeFiles({ dir, files }: Pick<SaveFiles, 'dir' | 'files'>): Promise<void> {
  for (const file of files) await rm(join(dir, file), { force: true });
}
