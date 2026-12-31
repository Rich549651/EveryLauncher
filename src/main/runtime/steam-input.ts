import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { childEnv } from './env';
import type { Runner } from './spawn';

/** Steam's own interface. */
export const STEAM_UI = '769';
const MARK = 'STEAM_INPUT_FOCUS';

/** The window of Steam's interface, from Game Mode's list of window, app and process ids. */
export function steamWindow(list: string): string | undefined {
  const ids = list.slice(list.indexOf('=') + 1).split(',').map((id) => id.trim());
  return ids.find((id, i) => i % 3 === 0 && /^\d+$/.test(id) && ids[i + 1] === STEAM_UI);
}

/** Tells when Steam's keyboard or one of its menus takes the controls, and when it is done. Returns how to stop. */
export async function watchSteamInput(changed: (steam: boolean) => void, run: Runner): Promise<() => void> {
  const { stdout } = await run('xprop', ['-display', ':0', '-root', 'GAMESCOPE_FOCUSABLE_WINDOWS'], { signal: AbortSignal.timeout(5_000) });
  const id = steamWindow(stdout);
  if (!id) return () => {};
  // Prints the value now, and again after each change.
  const child = spawn('xprop', ['-spy', '-display', ':0', '-id', id, MARK], { env: childEnv(process.env), stdio: ['ignore', 'pipe', 'ignore'] });
  let steam = false;
  const set = (value: boolean) => {
    if (value === steam) return;
    steam = value;
    changed(value);
  };
  child.on('error', () => {});
  child.on('exit', () => set(false));
  createInterface(child.stdout).on('line', (line) => {
    const value = new RegExp(`^${MARK}.*= (\\d+)`).exec(line)?.[1];
    set(value !== undefined && value !== '0');
  });
  return () => {
    changed = () => {};
    child.kill();
  };
}
