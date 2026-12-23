import { createHash } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { GameRef, StoreId } from '../../shared/domain';
import { gameRefSchema } from '../../shared/ipc';
import { atomicWrite, readIfExists } from '../runtime/fs';
import { imageType, type ImageFile } from './images';

const PARALLEL = 6;

/** Library covers, saved on disk so they also show offline. */
export class Covers {
  private readonly pending = new Map<string, Promise<ImageFile>>();
  private readonly waiting: (() => void)[] = [];
  private active = 0;

  constructor(
    private readonly dir: string,
    private readonly find: (ref: GameRef) => Promise<string | undefined>,
    private readonly download: (url: string) => Promise<ImageFile>,
  ) {}

  /** Answers `cover://art/<store>/<id>`, the only way the page can load a picture. */
  async respond(url: string): Promise<Response> {
    try {
      const [store, id] = new URL(url).pathname.slice(1).split('/').map(decodeURIComponent);
      const { data, type } = await this.get(gameRefSchema.parse({ store, id }));
      return new Response(new Uint8Array(data), { headers: { 'content-type': type === 'png' ? 'image/png' : 'image/jpeg' } });
    } catch {
      return new Response(null, { status: 404 });
    }
  }

  async clear(store: StoreId): Promise<void> {
    await rm(join(this.dir, store), { recursive: true, force: true });
  }

  private async get(ref: GameRef): Promise<ImageFile> {
    const url = await this.find(ref);
    if (!url) throw new Error('No cover');
    // The address changes when the store replaces a cover.
    const path = join(this.dir, ref.store, `${ref.id}-${createHash('sha256').update(url).digest('hex').slice(0, 12)}`);
    const saved = await readIfExists(path);
    const type = saved && imageType(saved);
    if (type) return { data: saved, type };
    let task = this.pending.get(path);
    if (!task) {
      task = this.limited(async () => {
        const image = await this.download(url);
        await atomicWrite(path, image.data);
        return image;
      }).finally(() => this.pending.delete(path));
      this.pending.set(path, task);
    }
    return task;
  }

  private async limited<T>(work: () => Promise<T>): Promise<T> {
    if (this.active >= PARALLEL) await new Promise<void>((next) => this.waiting.push(next));
    else this.active++;
    try {
      return await work();
    } finally {
      const next = this.waiting.shift(); // hands over our place
      if (next) next();
      else this.active--;
    }
  }
}
