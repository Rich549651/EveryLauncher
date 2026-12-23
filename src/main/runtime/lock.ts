import { mkdir, readFile, rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import { AppError } from '../errors';
import { isErrno, readIfExists, writeNew } from './fs';

/** Takes a lock shared by every EveryLauncher process. Locks left behind by a crash are replaced. */
export async function acquireLock(path: string, busy: string): Promise<() => Promise<void>> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await writeNew(path, `${process.pid} ${await startTime(process.pid)}`, 0o600);
      return () => rm(path, { force: true });
    } catch (error) {
      if (!isErrno(error, 'EEXIST')) throw error;
      const [pid, started] = ((await readIfExists(path))?.toString() ?? '').split(' ');
      if (!Number(pid)) break; // being written right now
      const current = await startTime(Number(pid));
      // The start time tells the owner apart from a newer process that got the same id.
      if (current !== null && (started === undefined || started === current)) break;
      await rm(path, { force: true });
    }
  }
  throw new AppError('conflict', busy, true);
}

/** Null when the process does not exist. */
async function startTime(pid: number): Promise<string | null> {
  try {
    const line = await readFile(`/proc/${pid}/stat`, 'utf8');
    return line.slice(line.lastIndexOf(')') + 2).split(' ')[19] ?? null; // the name before it may contain spaces
  } catch {
    return null;
  }
}
