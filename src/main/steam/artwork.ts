import { createHash } from 'node:crypto';
import { readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { ArtworkResult } from '../../shared/domain';
import type { ArtworkUrls, ImageFile } from '../artwork/images';
import { KeyRejected, type SteamGridDb, type SteamImage } from '../artwork/steamgriddb';
import { atomicWrite, readIfExists } from '../runtime/fs';

/** File name ending, and how to make the image from the store's own artwork. */
const IMAGES: Record<SteamImage, { suffix: string; from?: keyof ArtworkUrls; size?: [width: number, height: number] }> = {
  portrait: { suffix: 'p', from: 'tall', size: [600, 900] },
  wide: { suffix: '', from: 'wide', size: [920, 430] },
  hero: { suffix: '_hero', from: 'wide', size: [1920, 620] },
  logo: { suffix: '_logo' },
};
const recordsSchema = z.record(z.string(), z.string());
const hash = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');

export interface ArtworkTarget {
  accountId: number;
  /** As stored in shortcuts.vdf. */
  appId: number;
  title: string;
  urls: ArtworkUrls;
}

/** Saves pictures for our shortcuts in Steam's grid folder. Files that anyone else put there are left alone. */
export class SteamArtwork {
  constructor(
    private readonly steamRoot: string,
    /** Hashes of the files we wrote, so later changes made by the user or another tool are noticed. */
    private readonly recordsFile: string,
    private readonly tools: {
      download: (url: string) => Promise<ImageFile>;
      /** Cuts the middle out of a picture to fit this shape. */
      crop: (image: ImageFile, width: number, height: number) => Buffer;
    },
  ) {}

  async apply({ accountId, appId, title, urls }: ArtworkTarget, grids: SteamGridDb | null): Promise<ArtworkResult> {
    const result: ArtworkResult = { saved: 0, kept: 0, keyRejected: false };
    const game = await grids?.findGame(title).catch((error: unknown) => {
      result.keyRejected = error instanceof KeyRejected;
      return null;
    });
    const downloads = new Map<string, Promise<ImageFile>>();
    const original = (url: string) => {
      if (!downloads.has(url)) downloads.set(url, this.tools.download(url));
      return downloads.get(url)!;
    };
    const fromStore = async ({ from, size }: (typeof IMAGES)[SteamImage]): Promise<ImageFile | null> => {
      const url = from && urls[from];
      return url && size ? { data: this.tools.crop(await original(url), ...size), type: 'jpg' } : null;
    };

    const names = Object.keys(IMAGES) as SteamImage[];
    const found = await Promise.all(
      names.map(async (name) => {
        const best = game ? await grids!.image(game, name).catch(() => null) : null;
        return best ?? fromStore(IMAGES[name]).catch(() => null);
      }),
    );

    const { saved, kept } = await this.place(accountId, appId, Object.fromEntries(names.map((name, i) => [name, found[i]])));
    return { ...result, saved, kept };
  }

  /** Saves these pictures, except where someone else put one. */
  async place(accountId: number, appId: number, images: Partial<Record<SteamImage, ImageFile | null>>): Promise<{ saved: number; kept: number }> {
    const result = { saved: 0, kept: 0 };
    const dir = join(this.steamRoot, 'userdata', String(accountId), 'config/grid');
    const records = await this.records();
    for (const name of Object.keys(IMAGES) as SteamImage[]) {
      const image = images[name];
      if (!image) continue;
      const base = `${appId}${IMAGES[name].suffix}`;
      const present = (await readdir(dir).catch(() => [])).filter((file) => new RegExp(`^${base}\\.(png|jpe?g|webp|ico|tga)$`, 'i').test(file));
      const ours = await Promise.all(present.map(async (file) => records[`${accountId}/${file}`] === hash(await readFile(join(dir, file)))));
      if (ours.includes(false)) {
        result.kept++;
        continue;
      }
      const file = `${base}.${image.type}`;
      // Recorded first: if we stop in between, the worst case is a file we no longer touch.
      records[`${accountId}/${file}`] = hash(image.data);
      await atomicWrite(this.recordsFile, JSON.stringify(records));
      await atomicWrite(join(dir, file), image.data, 0o644);
      for (const old of present) if (old !== file) await rm(join(dir, old), { force: true }); // Steam would pick either
      result.saved++;
    }
    return result;
  }

  /** Deletes the pictures of a shortcut that is gone, except those the user chose. */
  async remove(accountId: number, appId: number): Promise<void> {
    const dir = join(this.steamRoot, 'userdata', String(accountId), 'config/grid');
    const records = await this.records();
    const mine = Object.keys(records).filter((key) => new RegExp(`^${accountId}/${appId}(p|_hero|_logo)?\\.\\w+$`).test(key));
    if (mine.length === 0) return;
    for (const key of mine) {
      const file = join(dir, key.slice(key.indexOf('/') + 1));
      const data = await readIfExists(file);
      if (data && hash(data) === records[key]) await rm(file, { force: true });
      delete records[key];
    }
    await atomicWrite(this.recordsFile, JSON.stringify(records));
  }

  private async records(): Promise<Record<string, string>> {
    try {
      return recordsSchema.parse(JSON.parse((await readIfExists(this.recordsFile))?.toString('utf8') ?? '{}'));
    } catch {
      return {}; // then nothing counts as ours, and existing files are kept
    }
  }
}
