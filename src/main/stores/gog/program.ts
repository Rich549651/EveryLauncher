import { join } from 'node:path';
import { z } from 'zod';
import { readIfExists } from '../../runtime/fs';
import type { ProtonLaunch } from '../../runtime/proton';
import { gameProgram, notStartable } from '../program';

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
  const raw = await readIfExists(join(install, `goggame-${id}.info`));
  let tasks;
  try {
    tasks = infoSchema.parse(JSON.parse(raw!.toString('utf8').replace(/^\uFEFF/, ''))).playTasks;
  } catch {
    throw notStartable();
  }
  const files = tasks.filter((task) => task.path && (task.type ?? 'FileTask') === 'FileTask');
  const task = files.find((t) => t.isPrimary) ?? files[0];
  if (!task) throw notStartable();
  return gameProgram(install, task.path!, splitArguments(task.arguments ?? ''), task.workingDir);
}

/** Splits like Windows does: only double quotes group words, and backslashes are ordinary. */
export function splitArguments(text: string): string[] {
  return [...text.matchAll(/(?:[^\s"]+|"[^"]*"?)+/g)].map(([word]) => word.replace(/"/g, ''));
}
