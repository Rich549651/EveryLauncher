import { dirname, join } from 'node:path';
import type { GameRef } from '../../../shared/domain';
import { gameRefSchema } from '../../../shared/ipc';
import { AppError } from '../../errors';
import { atomicWrite } from '../../runtime/fs';

const FLAG = '--run';
export const gameKey = ({ store, id }: GameRef) => `${store}:${id}`;
export const runOptions = (ref: GameRef) => `${FLAG} ${gameKey(ref)}`;
export const shimPath = (dir: string, { store, id }: GameRef) => join(dir, `${store}-${id}.desktop`);

/** The game a Steam shortcut asks for, `null` for a normal start, or `undefined` when it is not valid. */
export function parseRunArgument(argv: readonly string[]): GameRef | null | undefined {
  const at = argv.indexOf(FLAG);
  if (at < 0) return null;
  const [, store, id] = /^([^:]*):(.*)$/s.exec(argv[at + 1] ?? '') ?? [];
  return gameRefSchema.safeParse({ store, id }).data as GameRef | undefined;
}

/** A `.desktop` file that starts the AppImage. */
export function desktopEntry(launcher: string, title: string, { options, icon }: { options?: string; icon?: string } = {}): string {
  if (/["`$\\%\p{Cc}]/u.test(launcher)) throw new AppError('unavailable', 'Move EveryLauncher to a folder with a simpler name first.');
  const lines = [
    '[Desktop Entry]',
    'Type=Application',
    `Name=${title.replace(/[\p{Cc}\\]/gu, ' ').trim()}`,
    `Exec="${launcher}"${options ? ` ${options}` : ''}`,
    `Path=${dirname(launcher)}`,
    ...(icon ? [`Icon=${icon}`] : []),
    'Terminal=false',
    'Categories=Game;',
  ];
  return `${lines.join('\n')}\n`;
}

/** The file Steam reads to create a shortcut. It starts the game through us, so store paths can change later. */
export async function writeShim(dir: string, launcher: string, ref: GameRef, title: string): Promise<string> {
  const path = shimPath(dir, ref);
  await atomicWrite(path, desktopEntry(launcher, title, { options: runOptions(ref) }), 0o755);
  return path;
}
