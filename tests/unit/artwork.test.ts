import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Covers } from '../../src/main/artwork/covers';
import { Details, forPage } from '../../src/main/artwork/details';
import { downloadImage, imageType, onDomain, type ImageFile } from '../../src/main/artwork/images';
import { SteamGridDb } from '../../src/main/artwork/steamgriddb';
import { SteamArtwork } from '../../src/main/steam/artwork';

let dir: string;
beforeEach(async () => (dir = await mkdtemp(join(tmpdir(), 'el-art-'))));
afterEach(() => rm(dir, { recursive: true }));

const png = (text = '') => Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from(text)]);
const jpg = (text = '') => Buffer.concat([Buffer.from('ffd8ff', 'hex'), Buffer.from(text)]);
const reply = (body: Buffer | object, status = 200) => new Response(Buffer.isBuffer(body) ? new Uint8Array(body) : JSON.stringify(body), { status });

it('only accepts real pictures from expected hosts', async () => {
  const allowed = onDomain('epicgames.com');
  const get = (body: Buffer, status = 200) => vi.fn(async () => reply(body, status));
  expect((await downloadImage('https://cdn1.epicgames.com/a', allowed, get(png()))).type).toBe('png');
  await expect(downloadImage('https://cdn1.epicgames.com/a', allowed, get(Buffer.from('<html>')))).rejects.toThrow();
  await expect(downloadImage('https://cdn1.epicgames.com/a', allowed, get(png(), 500))).rejects.toThrow();
  for (const url of ['http://cdn1.epicgames.com/a', 'https://epicgames.com.evil.test/a', 'https://notepicgames.com/a', 'file:///etc/passwd']) {
    const never = get(png());
    await expect(downloadImage(url, allowed, never)).rejects.toThrow('host');
    expect(never).not.toHaveBeenCalled();
  }
  const redirected = Object.defineProperty(reply(png()), 'url', { value: 'https://evil.test/a' });
  await expect(downloadImage('https://cdn1.epicgames.com/a', allowed, async () => redirected)).rejects.toThrow('host');
  expect(imageType(Buffer.from('GIF89a'))).toBeNull();
});

it('saves covers, shares downloads, limits how many run, and forgets them on sign-out', async () => {
  let running = 0;
  let most = 0;
  const download = vi.fn(async (): Promise<ImageFile> => {
    most = Math.max(most, ++running);
    await new Promise((done) => setTimeout(done, 5));
    running--;
    return { data: jpg('cover'), type: 'jpg' };
  });
  const covers = new Covers(join(dir, 'covers'), async (kind, { id }, index) => (id === 'none' ? undefined : `https://x/${kind}/${id}/${index}`), download);
  const ids = Array.from({ length: 20 }, (_, i) => `g${i}`);
  const all = await Promise.all([...ids, 'g0'].map((id) => covers.respond(`cover://art/epic/${id}`)));
  expect(all.every((r) => r.status === 200 && r.headers.get('content-type') === 'image/jpeg')).toBe(true);
  expect(download).toHaveBeenCalledTimes(20);
  expect(most).toBe(6);
  await covers.respond('cover://art/epic/g0');
  expect(download).toHaveBeenCalledTimes(20);
  expect((await covers.respond('cover://shot/epic/g0/3')).status).toBe(200);
  expect(download).toHaveBeenLastCalledWith('https://x/shot/g0/3');
  for (const bad of ['other/epic/g0', 'shot/epic/g0/x', 'shot/epic/g0/-1']) expect((await covers.respond(`cover://${bad}`)).status).toBe(404);
  for (const bad of ['epic/none', 'epic/..%2F..%2Fx', 'steam/g0', 'epic', '']) expect((await covers.respond(`cover://art/${bad}`)).status).toBe(404);
  await covers.clear('epic');
  expect(await readdir(join(dir, 'covers'))).toEqual([]);
});

it('describes games, remembers it, and keeps working offline', async () => {
  const picture = (name: string) => ({ url_format: `https://i/${name}{formatter}.{ext}?x=1` });
  const answer = {
    summary: { '*': 'Allgemein', 'en-US': `  First  line.\n \nSecond. ${'word '.repeat(500)}` },
    game: {
      summary: null, developers: [{ name: 'Dev' }], publishers: null, genres: [{ name: { '*': 'Shooter' } }], game_modes: [{ name: 'Single player' }],
      first_release_date: '1990-09-26T00:00:00+0000', aggregated_rating: 85.5, background: picture('bg'), screenshots: Array.from({ length: 12 }, (_, i) => picture(`s${i}`)),
    },
  };
  let status = 200;
  const get = vi.fn(async (...request: unknown[]) => reply(request.length ? answer : {}, status));
  const make = () => new Details(join(dir, 'details'), 'https://db', null, get as unknown as typeof fetch, 1);
  const ref = { store: 'epic' as const, id: 'a:b' };
  const [found] = await Promise.all([make().find(ref)]);
  expect(get.mock.calls).toEqual([['https://db/platforms/epic/external_releases/a%3Ab', expect.anything()]]);
  expect(found).toMatchObject({ developers: ['Dev'], publishers: [], genres: ['Shooter'], released: '1990-09-26', score: 86, hero: 'https://i/bg_1600.jpg?x=1' });
  expect(found!.description).toMatch(/^First line\.\n\nSecond\. word .*word…$/);
  expect(found!.shots).toHaveLength(8);
  expect(JSON.stringify(forPage(found!, true))).not.toContain('https:');
  await make().find(ref);
  expect(get).toHaveBeenCalledTimes(1);

  // A month later the database is down: what was saved is still good.
  const file = join(dir, 'details/epic/a:b.json');
  await writeFile(file, JSON.stringify({ ...found, at: 0 }));
  status = 500;
  expect((await make().find(ref)).genres).toEqual(['Shooter']);
  await expect(make().find({ store: 'epic', id: 'new' })).rejects.toThrow('could not be loaded');
  get.mockRejectedValueOnce(new Error('no network')).mockResolvedValueOnce(reply(answer));
  expect((await make().find({ store: 'epic', id: 'second try' })).score).toBe(86);
  status = 404;
  expect(await make().find({ store: 'epic', id: 'unknown' })).toMatchObject({ shots: [], genres: [] });
});

it('finds games by title when the database does not know their id', async () => {
  const get = vi.fn(async (url: string) =>
    reply(url.startsWith('https://s?') ? { items: [{ id: 7, type: 'app', name: 'My Game™' }] } : { summary: { '*': 'Hello' }, game: { vertical_cover: { url_format: 'https://i/c{formatter}.{ext}' } } }));
  const titles: Record<string, string | undefined> = { a: 'My Game', b: 'Another' };
  const details = new Details(join(dir, 'titles'), 'https://db', { title: async ({ id }) => titles[id], search: 'https://s' }, get as unknown as typeof fetch, 1);
  expect(await details.find({ store: 'ea', id: 'a' })).toMatchObject({ description: 'Hello', cover: 'https://i/c.jpg' });
  expect(get.mock.calls[1]![0]).toBe('https://db/platforms/steam/external_releases/7');
  expect((await details.find({ store: 'ea', id: 'b' })).description).toBeUndefined();
  expect(get).toHaveBeenCalledTimes(3);
  await details.find({ store: 'gog', id: 'c' });
  expect(get.mock.calls[3]![0]).toBe('https://db/platforms/gog/external_releases/c');
});

describe('Steam artwork', () => {
  const grid = () => join(dir, 'userdata/1/config/grid');
  const target = { accountId: 1, appId: 3000000000, title: 'Apple\u2122: Test', urls: { tall: 'https://e/tall', wide: 'https://e/wide' } };
  const setup = () => {
    const download = vi.fn(async (url: string): Promise<ImageFile> => ({ data: jpg(url), type: 'jpg' }));
    const artwork = new SteamArtwork(dir, join(dir, 'records.json'), { download, crop: ({ data }, w, h) => Buffer.concat([data, Buffer.from(` ${w}x${h}`)]) });
    return { artwork, download };
  };
  /** A SteamGridDB that has a portrait and a logo, but nothing else. */
  const api = (status = 200) =>
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      const key = new Headers(init?.headers).get('authorization');
      if (url.startsWith('https://cdn2.steamgriddb.com/')) return key ? reply({}, 500) : reply(png(url));
      if (key !== 'Bearer k' || status !== 200) return reply({ success: false }, status === 200 ? 401 : status);
      if (url.includes('/search/')) return reply({ data: [{ id: 1, name: 'Apple Test 2' }, { id: 7, name: 'APPLE TEST' }] });
      if (url.includes('/grids/game/7?dimensions=600x900')) return reply({ data: [{ url: 'https://cdn2.steamgriddb.com/p' }] });
      if (url.includes('/logos/game/7')) return reply({ data: [{ url: 'https://cdn2.steamgriddb.com/l' }] });
      return reply({ data: [] }, 404);
    });

  it('deletes only its own pictures of a removed shortcut', async () => {
    const { artwork } = setup();
    await artwork.apply(target, null);
    await artwork.apply({ ...target, appId: 300000000 }, null);
    await writeFile(join(grid(), '3000000000_hero.jpg'), 'mine');
    await writeFile(join(grid(), '3000000000_logo.png'), 'mine too');
    await artwork.remove(1, 3000000000);
    expect((await readdir(grid())).sort()).toEqual(['300000000.jpg', '3000000000_hero.jpg', '3000000000_logo.png', '300000000_hero.jpg', '300000000p.jpg']);
  });

  it('uses the store pictures without a key, downloading each once', async () => {
    const { artwork, download } = setup();
    expect(await artwork.apply(target, null)).toEqual({ saved: 3, kept: 0, keyRejected: false });
    expect((await readdir(grid())).sort()).toEqual(['3000000000.jpg', '3000000000_hero.jpg', '3000000000p.jpg']);
    expect(await readFile(join(grid(), '3000000000p.jpg'), 'latin1')).toContain('tall 600x900');
    expect(download).toHaveBeenCalledTimes(2);
  });

  it('prefers SteamGridDB, fills gaps from the store, and replaces its own older files', async () => {
    const { artwork } = setup();
    await artwork.apply(target, null);
    expect(await artwork.apply(target, new SteamGridDb('k', api()))).toEqual({ saved: 4, kept: 0, keyRejected: false });
    expect((await readdir(grid())).sort()).toEqual(['3000000000.jpg', '3000000000_hero.jpg', '3000000000_logo.png', '3000000000p.png']);
  });

  it('never touches pictures from the user or another tool', async () => {
    const { artwork } = setup();
    await mkdir(grid(), { recursive: true });
    await writeFile(join(grid(), '3000000000p.png'), 'mine');
    await writeFile(join(grid(), '3000000000.json'), '{}');
    expect(await artwork.apply(target, null)).toMatchObject({ saved: 2, kept: 1 });
    await writeFile(join(grid(), '3000000000_hero.jpg'), 'changed later');
    expect(await artwork.apply(target, null)).toMatchObject({ saved: 1, kept: 2 });
    expect(await readFile(join(grid(), '3000000000p.png'), 'utf8')).toBe('mine');
    expect(await readFile(join(grid(), '3000000000_hero.jpg'), 'utf8')).toBe('changed later');
    await writeFile(join(dir, 'records.json'), 'damaged');
    expect(await artwork.apply(target, null)).toMatchObject({ saved: 0, kept: 3 });
  });

  it('still uses store pictures when the key is refused, the service fails or the title differs', async () => {
    const { artwork } = setup();
    expect(await artwork.apply(target, new SteamGridDb('wrong', api()))).toEqual({ saved: 3, kept: 0, keyRejected: true });
    expect(await artwork.apply(target, new SteamGridDb('k', api(500)))).toEqual({ saved: 3, kept: 0, keyRejected: false });
    expect(await artwork.apply({ ...target, title: 'Apple' }, new SteamGridDb('k', api()))).toMatchObject({ saved: 3 });
    expect(await artwork.apply({ ...target, urls: {} }, null)).toMatchObject({ saved: 0 });
  });
});
