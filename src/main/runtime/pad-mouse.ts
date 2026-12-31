import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { childEnv } from './env';
import script from './pad-mouse.py?raw';

/**
 * Whether Steam itself gives a controller other than the Deck's a mouse layout. It writes which layouts
 * it loaded after each change; by default the one for Xbox controllers is empty.
 */
export function steamMovesPad(log: string, app: string): boolean {
  const latest = log.slice(log.lastIndexOf(`URL Forcing to window type: k_EWindowTypeGame, ${app}`));
  return [...latest.matchAll(/Loaded Config for .* App ID (\d+), Controller \d+: (\S+)/g)].some(
    ([, id, file]) => id === app && !/\/(empty|desktop_neptune)\.vdf$/.test(file!),
  );
}

export interface PadMouse {
  /** Leaves the controllers to someone else for a while. */
  pause(paused: boolean): void;
  stop(): void;
}

/** Makes Xbox controllers work as a mouse, and calls `pressed` for each press of X. */
export async function startPadMouse(pressed: () => void, app: string, steamLog: string): Promise<PadMouse> {
  const log = await readFile(steamLog, 'utf8').catch(() => '');
  // Never both, or everything would happen twice.
  const args = ['-I', '-c', script, ...(steamMovesPad(log, app) ? ['buttons'] : [])];
  const child = spawn('/usr/bin/python3', args, { env: childEnv(process.env), stdio: ['pipe', 'pipe', 'ignore'] });
  child.on('error', () => {});
  child.stdin.on('error', () => {});
  createInterface(child.stdout).on('line', (line) => line === 'X' && pressed());
  return {
    pause: (paused) => void (child.stdin.writable && child.stdin.write(paused ? '-' : '+')),
    stop: () => void child.kill(),
  };
}
