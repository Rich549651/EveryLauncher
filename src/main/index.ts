import { app, nativeImage, protocol, type BrowserWindow } from 'electron';
import type { GameRef, JobKind, StoreId, StoreState } from '../shared/domain';
import { JOBS_CHANGED } from '../shared/ipc';
import { Covers } from './artwork/covers';
import { downloadImage, onDomain, type ImageFile } from './artwork/images';
import { SteamGridDb } from './artwork/steamgriddb';
import { ConfigStore } from './config/store';
import { AppError } from './errors';
import { registerIpc, type Handlers } from './ipc/register';
import { resolvePaths } from './paths';
import { avoidDoubleTyping } from './runtime/env';
import { JobManager } from './runtime/jobs';
import { Proton } from './runtime/proton';
import { Storage } from './runtime/storage';
import { run } from './runtime/spawn';
import { LEGENDARY, ToolManager, UMU } from './runtime/tools';
import { SteamArtwork } from './steam/artwork';
import { Ledger } from './steam/shortcuts/ledger';
import { SteamService } from './steam/shortcuts/service';
import { parseRunArgument } from './steam/shortcuts/shim';
import type { StoreAdapter, JobContext } from './stores/adapter';
import { createEpicStore } from './stores/epic';
import { EpicInstalls } from './stores/epic/installs';
import { Legendary } from './stores/epic/legendary';
import { EpicLogin } from './stores/epic/login';
import { createMockStores } from './stores/mock';
import { StoreRegistry } from './stores/registry';
import { onExit } from './runtime/exit';
import { createWindow, pageUrl } from './window';

avoidDoubleTyping(process.env); // must run before Electron starts GTK

const paths = resolvePaths(process.env);
const requested = parseRunArgument(process.argv); // a game started from its Steam shortcut
app.setPath('userData', requested === null ? paths.electron : paths.electronRun); // also scopes the single-instance lock

protocol.registerSchemesAsPrivileged([{ scheme: 'cover', privileges: { standard: true, secure: true } }]);

let window: BrowserWindow | null = null;

function downloadStoreImage(url: string): Promise<ImageFile> {
  const test = app.isPackaged ? undefined : process.env['EVERYLAUNCHER_TEST_LOGIN'];
  return downloadImage(url, (target) => target.origin === test || onDomain('epicgames.com')(target));
}

function crop({ data }: ImageFile, width: number, height: number): Buffer {
  const image = nativeImage.createFromBuffer(data);
  if (image.isEmpty()) throw new Error('Not a usable image');
  const size = image.getSize();
  const scale = Math.min(size.width / width, size.height / height);
  const [w, h] = [Math.round(width * scale), Math.round(height * scale)];
  const part = image.crop({ x: Math.floor((size.width - w) / 2), y: Math.floor((size.height - h) / 2), width: w, height: h });
  return part.resize({ width, height, quality: 'best' }).toJPEG(90);
}

/** EA and Ubisoft are still demo stores. EVERYLAUNCHER_DEMO_STATE makes Epic one too, for tests. */
function createStores(): StoreAdapter[] {
  const demo = process.env['EVERYLAUNCHER_DEMO_STATE'] as StoreState | undefined;
  if (demo) return createMockStores(demo);
  // Test doubles, never honoured in the packaged app.
  const testTool = app.isPackaged ? undefined : process.env['EVERYLAUNCHER_TEST_LEGENDARY'];
  const testUmu = app.isPackaged ? undefined : process.env['EVERYLAUNCHER_TEST_UMU'];
  const testLogin = app.isPackaged ? undefined : process.env['EVERYLAUNCHER_TEST_LOGIN'];
  const tools = new ToolManager(paths.bin);
  const legendary = new Legendary(paths.epicConfig, testTool ? async () => testTool : () => tools.ensure(LEGENDARY), run);
  const login = new EpicLogin(() => window, testLogin ? { start: `${testLogin}/login`, finish: `${testLogin}/redirect` } : undefined);
  const proton = new Proton(paths, testUmu ? async () => testUmu : () => tools.ensure(UMU), run);
  const installs = new EpicInstalls(legendary, paths.epicPartials);
  const others = createMockStores().filter((store) => store.id !== 'epic');
  return [createEpicStore({ legendary, installs, proton, cacheFile: paths.epicLibrary, login }), ...others];
}

function createHandlers(stores: StoreRegistry): Handlers {
  const config = new ConfigStore(paths.config);
  const storage = new Storage(paths.games);
  const launcher = process.env['APPIMAGE'] ?? (app.isPackaged ? undefined : process.env['EVERYLAUNCHER_TEST_APPIMAGE']);
  const steam = new SteamService({ ...paths, launcher }, config, new Ledger(paths.ledger));
  const artwork = new SteamArtwork(paths.steamRoot, paths.artworkRecords, { download: downloadStoreImage, crop });
  const covers = new Covers(
    paths.covers,
    async (ref) => {
      const url = (await stores.get(ref.store).artwork?.(ref))?.tall;
      return url && `${url}?w=360&h=480&resize=1`; // twice the size of a card
    },
    downloadStoreImage,
  );
  protocol.handle('cover', ({ url }) => covers.respond(url));
  const jobs = new JobManager((list) => {
    if (window && !window.isDestroyed()) window.webContents.send(JOBS_CHANGED, list);
  });
  onExit(() => jobs.cancelAll());

  const gameJob = async (kind: JobKind, ref: GameRef, work: (adapter: StoreAdapter, ctx: JobContext) => Promise<unknown>) => {
    const adapter = stores.get(ref.store);
    const game = await stores.game(ref);
    return jobs.start({ kind, label: game.title, store: ref.store, game: ref }, (ctx) => work(adapter, ctx));
  };
  const setupJob = async (kind: 'setup' | 'repair', id: StoreId) => {
    const adapter = stores.get(id);
    const { setup } = adapter;
    if (!setup) throw new AppError('unavailable', `${adapter.name} does not need setup.`);
    return jobs.start({ kind, label: adapter.clientName, store: id }, kind === 'setup' ? setup.install : setup.repair);
  };

  return {
    'stores:list': () => stores.list(),
    'stores:status': (id) => stores.get(id).getStatus(),
    'stores:beginAuth': (id) => stores.get(id).auth.begin(),
    'stores:completeAuth': ({ store, code }) => stores.get(store).auth.complete({ code }),
    'stores:cancelAuth': async (id) => stores.get(id).auth.cancel?.(),
    'stores:signOut': async (id) => {
      await stores.get(id).auth.signOut();
      await covers.clear(id);
    },
    'stores:setup': (id) => setupJob('setup', id),
    'stores:repair': (id) => setupJob('repair', id),
    'library:list': async () => steam.mark(await stores.library(false)),
    'library:refresh': async () => steam.mark(await stores.library(true)),
    'library:get': (ref) => stores.game(ref),
    'games:locations': () => storage.list(),
    'games:installInfo': async (ref) => {
      const info = await stores.get(ref.store).installInfo?.(ref);
      if (!info) throw new AppError('unavailable', 'This store installs games itself.');
      return info;
    },
    'games:install': async ({ ref, location }) => {
      const directory = location === undefined ? undefined : await storage.directory(location);
      return gameJob('install', ref, (adapter, ctx) => adapter.install(ref, { directory }, ctx));
    },
    'games:update': (ref) =>
      gameJob('update', ref, async (adapter, ctx) => {
        if (!adapter.update) throw new AppError('unavailable', 'This store updates games itself.');
        await adapter.update(ref, ctx);
      }),
    'games:discard': async (ref) => {
      if (jobs.isActive(ref)) throw new AppError('conflict', 'Cancel the download first.');
      await stores.get(ref.store).discard?.(ref);
    },
    'games:uninstall': (ref) => gameJob('uninstall', ref, (adapter, ctx) => adapter.uninstall(ref, ctx)),
    'games:launch': (ref) => gameJob('launch', ref, (adapter, ctx) => adapter.launch(ref, ctx)),
    'jobs:list': async () => jobs.list(),
    'jobs:cancel': async (id) => jobs.cancel(id),
    'steam:accounts': () => steam.accounts(),
    'steam:selectAccount': (id) => steam.selectAccount(id),
    'steam:previewShortcuts': async () => steam.preview((await stores.library(false)).filter((game) => game.installed && !stores.get(game.ref.store).demo)),
    'steam:addShortcut': async (ref) => {
      const game = await stores.game(ref);
      if (!game.installed || stores.get(ref.store).demo) throw new AppError('unavailable', 'Only installed games can be added to Steam.');
      await steam.add(game);
    },
    'steam:applyArtwork': async (ref) => {
      const [game, shortcut, key] = await Promise.all([stores.game(ref), steam.find(ref), config.artworkKey()]);
      if (!shortcut) throw new AppError('not-found', 'Add this game to Steam first.');
      const urls = (await stores.get(ref.store).artwork?.(ref)) ?? {};
      return artwork.apply({ ...shortcut, title: game.title, urls }, key ? new SteamGridDb(key) : null);
    },
    'settings:get': () => config.settings(),
    'settings:setArtworkKey': (key) => config.setArtworkKey(key),
    'app:info': async () => ({ version: app.getVersion() }),
    'app:quit': async () => app.quit(),
  };
}

function openWindow(stores: StoreRegistry, failure?: string): void {
  registerIpc(
    createHandlers(stores),
    (event) => event.senderFrame !== null && event.senderFrame === window?.webContents.mainFrame && event.senderFrame.url.startsWith(pageUrl),
  );
  window = createWindow(failure);
}

/** Plays one game without showing our own window, unless something goes wrong. */
async function runGame(ref: GameRef | undefined): Promise<void> {
  const stores = new StoreRegistry(createStores());
  const abort = new AbortController();
  onExit(() => abort.abort());
  try {
    if (!ref) throw new AppError('invalid-request', 'This Steam shortcut is not valid. Remove it and add the game again.');
    await stores.get(ref.store).launch(ref, { signal: abort.signal, progress: () => {}, log: () => {} });
  } catch (error) {
    // Steam can start a shortcut twice in a row; the first one is already playing.
    const running = error instanceof AppError && error.code === 'conflict';
    if (!abort.signal.aborted && !running) {
      await app.whenReady();
      return openWindow(stores, error instanceof AppError ? error.message : 'Something went wrong.');
    }
  }
  app.quit();
}

app.on('window-all-closed', () => app.quit());
if (requested !== null) {
  void runGame(requested);
} else if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (window?.isMinimized()) window.restore();
    window?.focus();
  });
  void app.whenReady().then(() => openWindow(new StoreRegistry(createStores())));
}
