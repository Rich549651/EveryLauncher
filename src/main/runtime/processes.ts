import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import { join } from 'node:path';

export interface Program {
  pid: number;
  /** Path inside the folder that was searched. */
  file: string;
}

/**
 * Windows programs that are running from a folder. Goes by the files they have loaded, because
 * under Wine the command line and the working directory often say nothing useful.
 */
export async function programsIn(folder: string, proc = '/proc'): Promise<Program[]> {
  const root = `${await realpath(folder).catch(() => folder)}/`;
  const found = await Promise.all(
    (await readdir(proc)).filter((name) => /^\d+$/.test(name)).map(async (pid) => {
      try {
        if (!/\.exe/i.test(await readFile(join(proc, pid, 'cmdline'), 'latin1'))) return [];
        const maps = await readFile(join(proc, pid, 'maps'), 'utf8');
        const files = maps.split('\n').flatMap((line) => {
          const at = line.indexOf(root);
          return at >= 0 && /\.exe$/i.test(line) ? [line.slice(at + root.length)] : [];
        });
        return [...new Set(files)].map((file) => ({ pid: Number(pid), file }));
      } catch {
        return []; // it has ended, or belongs to someone else
      }
    }),
  );
  return found.flat();
}

export const isRunning = (pid: number): Promise<boolean> => stat(`/proc/${pid}`).then(() => true, () => false);
