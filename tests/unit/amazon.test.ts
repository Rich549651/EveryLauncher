import { createHash, generateKeyPairSync } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Proton } from '../../src/main/runtime/proton';
import { run } from '../../src/main/runtime/spawn';
import type { JobContext } from '../../src/main/stores/adapter';
import { createAmazonStore } from '../../src/main/stores/amazon';
import { AmazonApi } from '../../src/main/stores/amazon/api';
import { AmazonClient } from '../../src/main/stores/amazon/client';
import { layOut, readManifest } from '../../src/main/stores/amazon/manifest';
import { AMAZON_CODE, AMAZON_TEST_KEY, FakeAmazon, manifest, PRODUCT } from '../fixtures/amazon-server';

vi.mock('electron', () => ({}));
const { AMAZON_LOGIN } = await import('../../src/main/stores/login');

const ref = { store: 'amazon' as const, id: PRODUCT };
const ctx: JobContext = { signal: new AbortController().signal, progress: () => {}, log: () => {} };
let dir: string;
let amazon: FakeAmazon;
let server: Server;
const at = (...parts: string[]) => join(dir, ...parts);
const root = () => at('games/Amazon/Amazon Test');
const text = (...parts: string[]) => readFile(join(root(), ...parts), 'utf8');

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'el-amazon-'));
  amazon = new FakeAmazon();
  server = createServer((request, response) => void amazon.handle(request, response));
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
});
afterEach(async () => {
  server.closeAllConnections();
  server.close();
  await rm(dir, { recursive: true });
});

const build = (code: string | null = AMAZON_CODE) => {
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/amazon`;
  const api = new AmazonApi({ account: `${base}/account`, games: `${base}/games` }, AMAZON_TEST_KEY);
  const proton = new Proton({ steamRoot: at('steam'), prefixes: at('prefixes'), logs: at('logs') }, async () => resolve('tests/fixtures/fake-umu.py'), run);
  const client = new AmazonClient(at('amazon'), at('installed.json'), api, proton);
  const open = async () => {
    amazon.challenge = new URL(client.signInUrl).searchParams.get('openid.oa2.code_challenge')!;
    return code;
  };
  return createAmazonStore({ client, proton, cacheFile: at('cache.json'), partialsFile: at('partials.json'), login: { open, cancel: () => {} } });
};
async function signedIn() {
  const store = build();
  expect(await store.auth.complete({})).toEqual({ state: 'ready' });
  await store.getLibrary({ refresh: true });
  return store;
}
const game = async (store: ReturnType<typeof build>, refresh = false) => (await store.getLibrary({ refresh })).find((g) => g.ref.id === PRODUCT);

it('signs in, lists every page once, and signs out', async () => {
  const store = await signedIn();
  expect((await stat(at('amazon'))).mode & 0o777).toBe(0o700);
  expect((await stat(at('amazon/auth.json'))).mode & 0o777).toBe(0o600);
  expect(await store.getLibrary({ refresh: false })).toEqual([
    { ref, title: 'Amazon Test', installed: false, cover: true },
    { ref: { store: 'amazon', id: 'two' }, title: 'two', installed: false, cover: true },
  ]);
  expect(await readFile(at('cache.json'), 'utf8')).not.toMatch(/token1|refresh1/);
  expect(Object.keys(await store.artwork!(ref))).toEqual(['tall', 'wide']);
  await store.auth.signOut();
  expect(await store.getStatus()).toEqual({ state: 'signed-out' });
});

it('reports a rejected code and an expired sign-in, and renews a token by itself', async () => {
  await expect(build('wrong-code').auth.complete({})).rejects.toThrow('Amazon did not accept');
  amazon.expiresIn = '1';
  const store = await signedIn();
  expect(await readFile(at('amazon/auth.json'), 'utf8')).toContain('token2');
  amazon.revoked = true;
  await rm(at('cache.json'));
  await expect(store.getLibrary({ refresh: true })).rejects.toThrow('expired');
});

it('installs, plays and uninstalls', async () => {
  const store = await signedIn();
  const bytes = Object.values(amazon.files).reduce((sum, data) => sum + Buffer.byteLength(data), 0);
  expect(await store.installInfo!(ref)).toEqual({ downloadBytes: bytes, installBytes: bytes });
  const seen: number[] = [];
  await store.install(ref, { directory: at('games') }, { ...ctx, progress: (p) => seen.push(p) });
  expect(seen.at(-1)).toBe(1);
  expect(seen).toEqual([...seen].sort((a, b) => a - b));
  expect(await game(store)).toEqual({ ref, title: 'Amazon Test', installed: true, cover: true, sizeBytes: bytes });
  // One folder, although the list spells it in two ways.
  expect((await readdir(root())).sort()).toEqual(['Bin', 'fuel.json', 'old', 'redist', 'settings.ini']);
  expect(JSON.parse(await text('redist/launched.json')).args).toEqual([join(root(), 'redist/vc.exe'), '/q']);
  expect(await readdir(at('amazon/libraries'))).toEqual(['Amazon Games Services', 'version']);
  expect(await store.saves!(ref)).toBeNull();

  const playing = store.launch(ref, ctx);
  const launched = async () => JSON.parse(await text('Bin/launched.json').catch(() => 'null'));
  await expect.poll(launched, { timeout: 5000 }).not.toBeNull();
  const { args, env } = await launched();
  expect(args).toEqual([join(root(), 'Bin/Game.exe'), '-w', 'a b']);
  expect(env).toMatchObject({ STORE: 'amazon', AMAZON_GAMES_FUEL_ENTITLEMENT_ID: `claim-${PRODUCT}`, AMAZON_GAMES_FUEL_PRODUCT_SKU: `sku-${PRODUCT}`, AMAZON_GAMES_FUEL_DISPLAY_NAME: 'Ann' });
  expect(env.FUEL_DIR).toBe(`Z:${at('amazon/libraries/Amazon Games Services/Legacy').replace(/\//g, '\\')}`);
  await writeFile(join(root(), 'Bin/quit'), '');
  expect(await playing).toEqual({ exitCode: 0 });

  await store.uninstall(ref, ctx);
  expect(await readdir(at('games/Amazon'))).toEqual([]);
  expect(await game(store)).toMatchObject({ installed: false });
  await store.install(ref, { directory: at('games') }, ctx);
  expect(await text('Bin/Game.exe')).toBe('game 1');
});

it('continues inside a file after losing the connection, and with a new address when the old one expires', async () => {
  const store = await signedIn();
  amazon.cut = 100_000;
  await store.install(ref, { directory: at('games') }, ctx);
  expect(amazon.served).toContain('bin/data.pak@100000');
  expect((await readFile(join(root(), 'Bin/data.pak'))).equals(amazon.files['bin/data.pak'] as Buffer)).toBe(true);

  await store.uninstall(ref, ctx);
  const files = amazon.handle.bind(amazon);
  let expired = false;
  amazon.handle = async (request, response) => {
    if (!expired && request.url!.includes('/cdn/game/files/')) {
      expired = true;
      amazon.address = 2;
    }
    return files(request, response);
  };
  await store.install(ref, { directory: at('games') }, ctx);
  expect(await game(store)).toMatchObject({ installed: true });
}, 20_000);

it('cancels, resumes with what it has, and deletes only what it created', async () => {
  const store = await signedIn();
  const abort = new AbortController();
  await expect(store.install(ref, { directory: at('games') }, { ...ctx, signal: abort.signal, progress: (p) => p > 0.1 && abort.abort() })).rejects.toThrow();
  expect(await game(store)).toMatchObject({ installed: false, partial: true });
  await store.install(ref, {}, ctx);
  expect(await game(store)).toMatchObject({ installed: true });
  expect((await readdir(root(), { recursive: true })).filter((name) => name.endsWith('-part'))).toEqual([]);
  amazon.served.length = 0;
  await store.update!(ref, ctx); // nothing to do
  expect(amazon.served).toEqual([]);
  await store.uninstall(ref, ctx);
  await mkdir(root(), { recursive: true });
  await writeFile(join(root(), 'mine.txt'), 'x');
  amazon.damage = true;
  const failing = new AbortController();
  setTimeout(() => failing.abort(), 300);
  await expect(store.install(ref, { directory: at('games') }, { ...ctx, signal: failing.signal })).rejects.toThrow();
  expect(await game(store)).toMatchObject({ installed: false }); // damaged files never count
  await store.discard!(ref);
  expect(await readdir(at('games/Amazon'))).toEqual(['Amazon Test']);
  expect(await text('mine.txt')).toBe('x');
}, 20_000);

it('updates only what changed, and finishes an interrupted update even when yet another version came out', async () => {
  const store = await signedIn();
  await store.install(ref, { directory: at('games') }, ctx);
  await writeFile(join(root(), 'settings.ini'), 'changed by the game');
  const first = { ...amazon.files };
  amazon.version = 'v2';
  amazon.files = { ...first, 'Bin\\Game.exe': 'game 2', 'new/big.pak': Buffer.alloc(500_000, 'x') };
  delete amazon.files['old\\gone.txt'];
  expect(await game(store, true)).toMatchObject({ update: 'available' });
  amazon.served.length = 0;
  const abort = new AbortController();
  await expect(store.update!(ref, { ...ctx, signal: abort.signal, progress: (p) => p > 0.3 && abort.abort() })).rejects.toThrow();
  expect(await game(store)).toMatchObject({ update: 'unfinished' });
  await expect(store.launch(ref, ctx)).rejects.toThrow('was not finished');

  // The next version takes a change back, so the file on disk is wrong although it looks unchanged.
  amazon.version = 'v3';
  amazon.files = { ...amazon.files, 'Bin\\Game.exe': 'game 1' };
  await writeFile(join(root(), 'Bin/Game.exe'), 'game 2');
  await store.update!(ref, ctx);
  expect(await game(store, true)).not.toHaveProperty('update');
  expect([await text('Bin/Game.exe'), await text('settings.ini')]).toEqual(['game 1', 'changed by the game']);
  expect((await readdir(root())).sort()).toEqual(['Bin', 'fuel.json', 'new', 'redist', 'settings.ini']);
  expect(amazon.served).not.toContain('settings.ini');
});

it('only accepts file lists that Amazon signed', async () => {
  const files = { 'a.txt': 'one' };
  for (const xz of [true, false]) {
    expect(await readManifest(manifest(files, { xz }), AMAZON_TEST_KEY)).toEqual([{ path: 'a.txt', size: 3, hash: createHash('sha256').update('one').digest('hex') }]);
  }
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
  await expect(readManifest(manifest(files, { key: privateKey }), AMAZON_TEST_KEY)).rejects.toThrow('could not be read');
  await expect(readManifest(manifest(files), undefined)).rejects.toThrow('could not be read');
  await expect(readManifest(manifest(files).subarray(0, 40), AMAZON_TEST_KEY)).rejects.toThrow('could not be read');
});

it('keeps files inside the game folder and one spelling for each folder', () => {
  const file = (path: string) => ({ path, size: 1, hash: 'x' });
  expect(layOut([file('Data\\A.txt'), file('data/b.txt')], ['DATA/c.txt']).map(({ path }) => path)).toEqual(['DATA/A.txt', 'DATA/b.txt']);
  for (const path of ['..\\x', 'a/../../x', 'C:\\x', '', '/']) expect(() => layOut([file(path)])).toThrow('unsafe');
  expect(layOut([file('/etc/x')])[0]!.path).toBe('etc/x');
});

it('takes the code from the address Amazon ends on', () => {
  const read = (query: string) => AMAZON_LOGIN.read(new URL(`https://www.amazon.com/?${query}`), '');
  expect(read('openid.oa2.authorization_code=ANabcDEF123456%2Bx&openid.mode=id_res')).toBe('ANabcDEF123456+x');
  expect(read('openid.mode=cancel')).toBeNull();
});
