import { realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { matchCase } from './saves';

/** Undoes the escapes in Wine's registry files. */
export const registryText = (value: string): string =>
  value.replace(/\\x([0-9a-f]{1,4})|\\(.)/gi, (_all, hex?: string, other?: string) => (hex ? String.fromCharCode(parseInt(hex, 16)) : other!));

/** Where a Windows path is, or null when it is not a complete one. */
export async function toLinux(prefix: string, path: string): Promise<string | null> {
  const [, drive, rest] = /^([a-z]):[\\/](.+)$/is.exec(path) ?? [];
  if (!drive) return null;
  const parts = rest!.split(/[\\/]+/).filter(Boolean);
  if (parts.includes('..')) return null;
  const root = drive.toLowerCase() === 'c' ? join(prefix, 'drive_c') : await realpath(join(prefix, 'dosdevices', `${drive.toLowerCase()}:`)).catch(() => null);
  return root && matchCase(root, parts);
}
