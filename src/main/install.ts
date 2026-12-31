import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { chmod, copyFile, mkdir, open, realpath, rename, rm, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { InstallView } from '../shared/domain';
import { AppError } from './errors';
import { atomicWrite, isErrno, syncDir } from './runtime/fs';
import { desktopEntry } from './steam/shortcuts/shim';

export interface InstallPaths {
  /** Where the AppImage belongs. Steam shortcuts point here, so updates keep this name. */
  target: string;
  /** Shown in the desktop's application menu, and what Steam is given to add us. */
  menuEntry: string;
  icon: string;
}

const canonical = (path: string) => realpath(path).catch(() => path);

/** What to offer when the AppImage was started from somewhere else, such as Downloads. Null when it is in its place. */
export async function installView(source: string | undefined, { target }: Pick<InstallPaths, 'target'>): Promise<InstallView | null> {
  if (!source || (await canonical(source)) === (await canonical(target))) return null;
  return { update: await stat(target).then(() => true, () => false) };
}

/** Puts the AppImage in its place, with an entry in the application menu. Also updates an older one. */
export async function installApp(source: string, icon: Uint8Array, paths: InstallPaths): Promise<void> {
  const { target } = paths;
  const temp = join(dirname(target), `.EveryLauncher-${process.pid}.tmp`); // that folder is shared with other apps
  try {
    await mkdir(dirname(target), { recursive: true });
    await copyFile(source, temp);
    await chmod(temp, 0o755);
    const handle = await open(temp, 'r+');
    await handle.sync().finally(() => handle.close());
    if ((await fingerprint(temp)) !== (await fingerprint(source))) throw new Error('Damaged copy');
    // An older version that is still running keeps its own file.
    await rename(temp, target);
    await syncDir(dirname(target));
  } catch (error) {
    await rm(temp, { force: true });
    throw new AppError('unavailable', isErrno(error, 'ENOSPC') ? 'There is not enough free space.' : 'EveryLauncher could not be copied to your Applications folder.', true);
  }
  await writeMenuEntry(icon, paths);
}

export async function writeMenuEntry(icon: Uint8Array, { target, menuEntry, icon: iconFile }: InstallPaths): Promise<void> {
  await atomicWrite(iconFile, icon, 0o644);
  await atomicWrite(menuEntry, desktopEntry(target, 'EveryLauncher', { icon: iconFile }), 0o755);
}

async function fingerprint(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}
