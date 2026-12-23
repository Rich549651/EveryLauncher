import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Covers } from '../../src/main/artwork/covers';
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
  const covers = new Covers(join(dir, 'covers'), async ({ id }) => (id === 'none' ? undefined : `https://x/${id}`), download);
  const ids = Array.from({ length: 20 }, (_, i) => `g${i}`);
  const all = await Promise.all([...ids, 'g0'].map((id) => covers.respond(`cover://art/epic/${id}`)));
  expect(all.every((r) => r.status === 200 && r.headers.get('content-type') === 'image/jpeg')).toBe(true);
  expect(download).toHaveBeenCalledTimes(20);
  expect(most).toBe(6);
  await covers.respond('cover://art/epic/g0');
  expect(download).toHaveBeenCalledTimes(20);
  for (const bad of ['epic/none', 'epic/..%2F..%2Fx', 'steam/g0', 'epic', '']) expect((await covers.respond(`cover://art/${bad}`)).status).toBe(404);
  await covers.clear('epic');
  expect(await readdir(join(dir, 'covers'))).toEqual([]);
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
