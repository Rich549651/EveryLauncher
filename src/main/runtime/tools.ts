import { createHash } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { AppError } from '../errors';
import { atomicWrite, readIfExists } from './fs';

export interface Tool {
  /** File name including the version, so an update never replaces a tool in use. */
  file: string;
  label: string;
  url: string;
  sha256: string;
}

export const LEGENDARY: Tool = {
  file: 'legendary-0.21.1',
  label: 'Epic Games support',
  url: 'https://github.com/legendary-gl/legendary/releases/download/0.21.1/legendary_linux_x64',
  sha256: 'dbed33bbe96031e65858233e4badf0a1d401bb6cb0cc995d1237cf3a0c826a45',
};

const DOWNLOAD_TIMEOUT = 120_000;
const matches = (data: Uint8Array, tool: Tool) => createHash('sha256').update(data).digest('hex') === tool.sha256;

/** Downloads pinned helper programs into our own folder. Nothing runs unless its checksum matches. */
export class ToolManager {
  private readonly pending = new Map<string, Promise<string>>();

  constructor(
    private readonly dir: string,
    private readonly download: typeof fetch = fetch,
  ) {}

  /** Path of the verified tool, downloading it first if needed. */
  ensure(tool: Tool): Promise<string> {
    let task = this.pending.get(tool.file);
    if (!task) {
      task = this.prepare(tool);
      this.pending.set(tool.file, task);
      task.catch(() => this.pending.delete(tool.file)); // allow another try
    }
    return task;
  }

  private async prepare(tool: Tool): Promise<string> {
    const path = join(this.dir, tool.file);
    const existing = await readIfExists(path);
    if (existing && matches(existing, tool) && (await stat(path)).mode & 0o100) return path;
    let data: Uint8Array;
    try {
      const response = await this.download(tool.url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      data = new Uint8Array(await response.arrayBuffer());
    } catch {
      throw new AppError('unavailable', `${tool.label} could not be downloaded. Check your connection.`, true);
    }
    if (!matches(data, tool)) throw new AppError('bad-file', `The download for ${tool.label} failed its safety check, so it was not used.`, true);
    await atomicWrite(path, data, 0o700);
    return path;
  }
}
