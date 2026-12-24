import { createHash } from 'node:crypto';
import { copyFile, mkdir, readdir, readFile, rm, stat, utimes } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { isErrno } from '../runtime/fs';

/** Where a game keeps its saves, by name. A single folder can have an empty name. */
export type Folders = Record<string, string>;

export interface SaveFiles {
  /** Sorted by path. `path` starts with the folder's name, and `from` is where the file is now. */
  files: { path: string; from: string }[];
  /** Same for two sets of files exactly when the files are the same. */
  print: string;
  /** When the newest file was changed, in ms. */
  newest: number;
}

export async function scan(where: string | Folders, matches: (path: string) => boolean = () => true): Promise<SaveFiles> {
  const files: SaveFiles['files'] = [];
  for (const [name, dir] of Object.entries(typeof where === 'string' ? { '': where } : where)) {
    const entries = await readdir(dir, { recursive: true, withFileTypes: true }).catch((error: unknown) => {
      if (isErrno(error, 'ENOENT')) return [];
      throw error;
    });
    for (const entry of entries) {
      const from = join(entry.parentPath, entry.name);
      const path = join(name, relative(dir, from));
      if (entry.isFile() && matches(path)) files.push({ path, from });
    }
  }
  files.sort((a, b) => (a.path < b.path ? -1 : 1));
  const hash = createHash('sha256');
  let newest = 0;
  for (const { path, from } of files) {
    const data = await readFile(from);
    hash.update(`${JSON.stringify(path)} ${data.length}\n`).update(data);
    newest = Math.max(newest, (await stat(from)).mtimeMs);
  }
  return { files, print: hash.digest('hex'), newest };
}

/** Copies files with their dates. Files of a folder that is not in `target` are left out. */
export async function copyFiles({ files }: Pick<SaveFiles, 'files'>, target: string | Folders): Promise<void> {
  const folders = Object.entries(typeof target === 'string' ? { '': target } : target);
  for (const { path, from } of files) {
    const [name, dir] = folders.find(([folder]) => folder === '' || path.startsWith(`${folder}/`)) ?? [];
    if (dir === undefined) continue;
    const to = join(dir, relative(name!, path));
    await mkdir(dirname(to), { recursive: true });
    await copyFile(from, to);
    const { mtime } = await stat(from);
    await utimes(to, mtime, mtime);
  }
}

export async function removeFiles({ files }: Pick<SaveFiles, 'files'>): Promise<void> {
  for (const { from } of files) await rm(from, { force: true });
}
