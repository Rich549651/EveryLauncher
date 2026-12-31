import { readFile } from 'node:fs/promises';
import type { ImageFile } from './artwork/images';
import type { SteamImage } from './artwork/steamgriddb';
import hero from './assets/hero.png?asset';
import icon from '../shared/icon.png?asset';
import logo from './assets/logo.png?asset';
import portrait from './assets/portrait.png?asset';
import wide from './assets/wide.png?asset';

/** Drawn by packaging/art/render.mjs. */
export const iconFile = icon;

/** Our own pictures for the Steam library. */
export async function steamPictures(): Promise<Record<SteamImage, ImageFile>> {
  const read = async (path: string): Promise<ImageFile> => ({ data: await readFile(path), type: 'png' });
  const [a, b, c, d] = await Promise.all([portrait, wide, hero, logo].map(read));
  return { portrait: a!, wide: b!, hero: c!, logo: d! };
}
