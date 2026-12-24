import { stat } from 'node:fs/promises';
import { normalize } from 'node:path';
import { AppError } from '../errors';
import type { ProtonLaunch } from '../runtime/proton';
import { matchCase } from './saves';

/** For a game whose own description of itself is missing or makes no sense. */
export const notStartable = () => new AppError('unavailable', 'This game does not say how to start it. Try installing it again.');

/** Finds a path that a game's files mention, written the Windows way. It has to be inside the game's folder. */
export async function insideGame(install: string, path: string): Promise<string> {
  const parts = normalize(path.replace(/\\/g, '/')).split('/').filter((part) => part && part !== '.');
  if (parts[0] === '..') throw notStartable();
  return matchCase(install, parts);
}

export async function gameProgram(install: string, path: string, args: readonly string[], workingDir = ''): Promise<Omit<ProtonLaunch, 'store' | 'id'>> {
  const exe = await insideGame(install, path);
  if (!(await stat(exe).catch(() => null))?.isFile()) throw new AppError('unavailable', "The game's files are incomplete. Try installing it again.");
  return { exe, args, cwd: await insideGame(install, workingDir), installPath: install };
}
