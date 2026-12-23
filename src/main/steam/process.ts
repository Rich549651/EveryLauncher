import { readFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';

const STEAM_NAMES = new Set(['steam', 'steamwebhelper']);

/** True if this user's Steam client is running. Errors reading /proc propagate, so callers fail closed. */
export async function isSteamRunning(procRoot = '/proc', uid = process.getuid!()): Promise<boolean> {
  const pids = (await readdir(procRoot)).filter((name) => /^\d+$/.test(name));
  const hits = await Promise.all(
    pids.map(async (pid) => {
      try {
        const dir = join(procRoot, pid);
        const name = (await readFile(join(dir, 'comm'), 'utf8')).trim();
        return STEAM_NAMES.has(name) && (await stat(dir)).uid === uid;
      } catch {
        return false; // the process exited while we were looking
      }
    }),
  );
  return hits.includes(true);
}
