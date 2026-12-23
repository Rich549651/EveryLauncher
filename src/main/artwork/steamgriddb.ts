import { z } from 'zod';
import { downloadImage, onDomain, type ImageFile } from './images';

const API = 'https://www.steamgriddb.com/api/v2';
const gamesSchema = z.object({ data: z.array(z.object({ id: z.int(), name: z.string() })) });
const imagesSchema = z.object({ data: z.array(z.object({ url: z.string() })) });

export class KeyRejected extends Error {}

export type SteamImage = 'portrait' | 'wide' | 'hero' | 'logo';
const QUERIES: Record<SteamImage, [kind: string, query: Record<string, string>]> = {
  portrait: ['grids', { dimensions: '600x900', mimes: 'image/png,image/jpeg' }],
  wide: ['grids', { dimensions: '920x430,460x215', mimes: 'image/png,image/jpeg' }],
  hero: ['heroes', { dimensions: '1920x620,3840x1240', mimes: 'image/png,image/jpeg' }],
  logo: ['logos', { mimes: 'image/png' }],
};

/** Titles must match apart from case, accents and punctuation: wrong artwork is worse than none. */
const plain = (title: string) => title.replace(/[™®©]/gu, '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

export class SteamGridDb {
  constructor(
    private readonly key: string,
    private readonly get: typeof fetch = fetch,
  ) {}

  async findGame(title: string): Promise<number | null> {
    const { data } = gamesSchema.parse(await this.call(`/search/autocomplete/${encodeURIComponent(title)}`) ?? { data: [] });
    return data.find(({ name }) => plain(name) === plain(title))?.id ?? null;
  }

  async image(game: number, image: SteamImage): Promise<ImageFile | null> {
    const [kind, query] = QUERIES[image];
    const { data } = imagesSchema.parse(await this.call(`/${kind}/game/${game}?${new URLSearchParams(query)}`) ?? { data: [] });
    // The key only goes to the API, never to the image server.
    return data[0] ? downloadImage(data[0].url, onDomain('steamgriddb.com'), this.get) : null;
  }

  private async call(path: string): Promise<unknown> {
    const response = await this.get(API + path, { headers: { authorization: `Bearer ${this.key}` }, signal: AbortSignal.timeout(20_000) });
    if (response.status === 401) throw new KeyRejected();
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  }
}
