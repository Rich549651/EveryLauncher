import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { access, readFile, statfs } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { StorageLocation } from '../../shared/domain';
import { AppError } from '../errors';

/** Linux filesystems only: Proton needs symlinks and case-sensitive names. */
const FILESYSTEMS = new Set(['ext4', 'btrfs', 'f2fs', 'xfs']);

interface Location extends StorageLocation {
  /** Never sent to the renderer, which picks a location by id. */
  directory: string;
}

/** Places games can be installed: the internal drive plus mounted SD cards and external drives. */
export class Storage {
  constructor(
    private readonly internalDir: string,
    private readonly mountsFile = '/proc/mounts',
    private readonly mediaRoot = '/run/media/',
  ) {}

  async list(): Promise<StorageLocation[]> {
    return (await this.locations()).map(({ id, label, freeBytes }) => ({ id, label, freeBytes }));
  }

  async directory(id: string): Promise<string> {
    const location = (await this.locations()).find((l) => l.id === id);
    if (!location) throw new AppError('not-found', 'That drive is no longer connected.');
    return location.directory;
  }

  private async locations(): Promise<Location[]> {
    const found: Location[] = [
      { id: 'internal', label: 'Internal storage', freeBytes: await freeBytes(this.internalDir), directory: this.internalDir },
    ];
    for (const line of (await readFile(this.mountsFile, 'utf8')).split('\n')) {
      const [device = '', rawPath = '', type = '', options = ''] = line.split(' ');
      const path = rawPath.replace(/\\([0-7]{3})/g, (_, octal: string) => String.fromCharCode(parseInt(octal, 8)));
      if (!path.startsWith(this.mediaRoot) || !FILESYSTEMS.has(type) || !options.split(',').includes('rw')) continue;
      try {
        await access(path, constants.W_OK);
        found.push({
          id: `drive-${createHash('sha256').update(path).digest('hex').slice(0, 12)}`,
          label: /\/mmcblk/.test(device) ? 'SD card' : 'External drive',
          freeBytes: await freeBytes(path),
          directory: join(path, 'EveryLauncher'),
        });
      } catch {
        // removed or not ours to write to
      }
    }
    return found;
  }
}

/** Free space at a path that may not exist yet. */
async function freeBytes(path: string): Promise<number> {
  try {
    const { bavail, bsize } = await statfs(path);
    return bavail * bsize;
  } catch (error) {
    if (path === dirname(path)) throw error;
    return freeBytes(dirname(path));
  }
}
