import { stat } from 'node:fs/promises';
import { join, normalize } from 'node:path';
import { z } from 'zod';
import { AppError } from '../../errors';
import { readIfExists } from '../../runtime/fs';
import type { ProtonLaunch } from '../../runtime/proton';
import { matchCase } from '../saves';

const infoSchema = z.object({
  playTasks: z.array(z.object({
    type: z.string().optional(),
    isPrimary: z.boolean().optional(),
    path: z.string().optional(),
    arguments: z.string().optional(),
    workingDir: z.string().optional(),
  })),
});

/** How to start a game, from the file GOG puts next to it. Works offline. */
export async function readProgram(id: string, install: string): Promise<Omit<ProtonLaunch, 'store' | 'id'>> {
  const broken = new AppError('unavailable', 'This game does not say how to start it. Try installing it again.');
  const raw = await readIfExists(join(install, `goggame-${id}.info`));
  let tasks;
  try {
    tasks = infoSchema.parse(JSON.parse(raw!.toString('utf8').replace(/^\uFEFF/, ''))).playTasks;
  } catch {
    throw broken;
  }
  const files = tasks.filter((task) => task.path && (task.type ?? 'FileTask') === 'FileTask');
  const task = files.find((t) => t.isPrimary) ?? files[0];
  if (!task) throw broken;
  const inside = async (path: string) => {
    const parts = normalize(path.replace(/\\/g, '/')).split('/').filter((part) => part && part !== '.');
    if (parts[0] === '..') throw broken;
    return matchCase(install, parts);
  };
  const exe = await inside(task.path!);
  if (!(await stat(exe).catch(() => null))?.isFile()) throw new AppError('unavailable', "The game's files are incomplete. Try installing it again.");
  return { exe, args: splitArguments(task.arguments ?? ''), cwd: await inside(task.workingDir ?? ''), installPath: install };
}

/** Splits like Windows does: only double quotes group words, and backslashes are ordinary. */
export function splitArguments(text: string): string[] {
  return [...text.matchAll(/(?:[^\s"]+|"[^"]*"?)+/g)].map(([word]) => word.replace(/"/g, ''));
}
