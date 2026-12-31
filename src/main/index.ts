import { app, nativeImage, protocol, type BrowserWindow } from 'electron';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { GameRef, InstallResult, JobKind, SaveChoice, SaveQuestion, StoreId, StoreState } from '../shared/domain';
import { JOBS_CHANGED } from '../shared/ipc';
import { iconFile, steamPictures } from './assets';
import { Covers } from './artwork/covers';
import { Details, forPage } from './artwork/details';
import { downloadImage, onDomain, type ArtworkUrls, type ImageFile } from './artwork/images';
import { STEAM_SEARCH } from './artwork/steam-store';
import { SteamGridDb } from './artwork/steamgriddb';
import { ConfigStore } from './config/store';
import { AppError } from './errors';
import { installApp, installView, writeMenuEntry } from './install';
import { registerIpc, type Handlers } from './ipc/register';
import { resolvePaths } from './paths';
import { avoidDoubleTyping, childEnv } from './runtime/env';
import { GameMode } from './runtime/game-mode';
import { JobManager } from './runtime/jobs';
import { Proton } from './runtime/proton';
import { Storage } from './runtime/storage';
import { run } from './runtime/spawn';
import { GOGDL, LEGENDARY, ToolManager, UMU } from './runtime/tools';
import { SaveQuestionError, SaveSync } from './saves/sync';
import { SteamArtwork } from './steam/artwork';
import { arrangeCleanup } from './steam/cleanup-unit';
import { Ledger } from './steam/shortcuts/ledger';
import { SteamService } from './steam/shortcuts/service';
import { parseRunArgument } from './steam/shortcuts/shim';
import type { StoreAdapter, JobContext } from './stores/adapter';
import { createAmazonStore } from './stores/amazon';
import { AmazonApi, AMAZON_ENDPOINTS, type AmazonEndpoints } from './stores/amazon/api';
import { AmazonClient } from './stores/amazon/client';
import { createEaStore } from './stores/ea';
import { createEpicStore } from './stores/epic';
import { Legendary } from './stores/epic/legendary';
import { createGogStore } from './stores/gog';
import { GogApi, GOG_ENDPOINTS, type GogEndpoints } from './stores/gog/api';
import { Gogdl } from './stores/gog/gogdl';
import { AMAZON_LOGIN, EPIC_LOGIN, GOG_LOGIN, WebLogin } from './stores/login';
import { createMockStores } from './stores/mock';
import { StoreRegistry } from './stores/registry';
import { createUbisoftStore } from './stores/ubisoft';
import { onExit } from './runtime/exit';
import { createWindow, pageUrl } from './window';

avoidDoubleTyping(process.env); // must run before Electron starts GTK

const paths = resolvePaths(process.env);
const requested = parseRunArgument(process.argv); // a game started from its Steam shortcut
app.setPath('userData', requested === null ? paths.electron : paths.electronRun); // also scopes the single-instance lock

protocol.registerSchemesAsPrivileged([{ scheme: 'cover', privileges: { standard: true, secure: true } }]);

let window: BrowserWindow | null = null;
const saves = new SaveSync(paths.saves);
const gameMode = new GameMode(run);
/** Set while a question is on screen for a game started from Steam. */
let answer: ((choice: SaveChoice | 'retry' | null) => void) | undefined;

function downloadStoreImage(url: string): Promise<ImageFile> {
  const test = app.isPackaged ? undefined : process.env['EVERYLAUNCHER_TEST_LOGIN'];
  return downloadImage(url, (target) => target.origin === test || onDomain('epicgames.com', 'gog.com', 'gog-statics.com', 'media-amazon.com', 'ssl-images-amazon.com', 'images-amazon.com')(target));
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

/** EVERYLAUNCHER_DEMO_STATE replaces them with demo stores, for tests. */
function createStores(): StoreAdapter[] {
  const demo = process.env['EVERYLAUNCHER_DEMO_STATE'] as StoreState | undefined;
  if (demo) return createMockStores(demo);
  // Test doubles, never honoured in the packaged app.
  const testTool = app.isPackaged ? undefined : process.env['EVERYLAUNCHER_TEST_LEGENDARY'];
  const testUmu = app.isPackaged ? undefined : process.env['EVERYLAUNCHER_TEST_UMU'];
  const testLogin = app.isPackaged ? undefined : process.env['EVERYLAUNCHER_TEST_LOGIN'];
  const tools = new ToolManager(paths.bin);
  const legendary = new Legendary(paths.epicConfig, testTool ? async () => testTool : () => tools.ensure(LEGENDARY), run);
  const testGogdl = app.isPackaged ? undefined : process.env['EVERYLAUNCHER_TEST_GOGDL'];
  const login = (page: typeof EPIC_LOGIN, path = '') =>
    new WebLogin(() => window, page, testLogin ? { start: `${testLogin}${path}/login`, finish: `${testLogin}${path}/redirect` } : undefined);
  const proton = new Proton(paths, testUmu ? async () => testUmu : () => tools.ensure(UMU), run, () => gameMode.showNextWindow());
  const testServer = <T extends Record<string, string>>(endpoints: T, store: string) =>
    testLogin ? (Object.fromEntries(Object.keys(endpoints).map((name) => [name, `${testLogin}/${store}/${name}`])) as T) : undefined;
  const api = new GogApi(testServer<GogEndpoints>(GOG_ENDPOINTS, 'gog'));
  const amazonApi = new AmazonApi(testServer<AmazonEndpoints>(AMAZON_ENDPOINTS, 'amazon'), app.isPackaged ? undefined : process.env['EVERYLAUNCHER_TEST_AMAZON_KEY']);
  const amazon = new AmazonClient(paths.amazonConfig, paths.amazonInstalled, amazonApi, proton);
  const amazonPage = {
    ...AMAZON_LOGIN,
    get start() {
      return amazon.signInUrl;
    },
  };
  const gogdl = new Gogdl(paths.gogConfig, paths.gogInstalled, api, proton, testGogdl ? async () => testGogdl : () => tools.ensure(GOGDL), run);
  return [
    createEpicStore({ legendary, proton, cacheFile: paths.epicLibrary, partialsFile: paths.epicPartials, login: login(EPIC_LOGIN) }),
    createGogStore({ gogdl, api, proton, cacheFile: paths.gogLibrary, partialsFile: paths.gogPartials, artworkFile: paths.gogArtwork, login: login(GOG_LOGIN, '/gog') }),
    createAmazonStore({ client: amazon, proton, cacheFile: paths.amazonLibrary, partialsFile: paths.amazonPartials, login: login(amazonPage, '/amazon') }),
    createEaStore({ proton, controls: gameMode, downloads: paths.eaDownloads, installer: testLogin && `${testLogin}/ea/installer.exe` }),
    createUbisoftStore({ proton, controls: gameMode, downloads: paths.ubisoftDownloads, installer: testLogin && `${testLogin}/ubisoft/installer.exe` }),
  ];
}

/** The AppImage we were started from. Undefined when running from source. */
const launcher = process.env['APPIMAGE'] ?? (app.isPackaged ? undefined : process.env['EVERYLAUNCHER_TEST_APPIMAGE']);

function createHandlers(stores: StoreRegistry): Handlers {
  const config = new ConfigStore(paths.config);
  const storage = new Storage(paths.games);
  // Only the unpacked copy (see packaging/launch.sh) is still there after a restart.
  const unpacked = app.isPackaged && process.execPath.startsWith(join(paths.data, 'app/'));
  const program = unpacked ? { exe: process.execPath, script: join(app.getAppPath(), 'out/main/cleanup.js') } : undefined;
  const steam = new SteamService(
    {
      ...paths,
      launcher,
      onRemoved: (account, appId) => artwork.remove(account, appId),
      onWaiting: (waiting) => arrangeCleanup(waiting, { program, units: paths.units, run }),
    },
    config,
    new Ledger(paths.ledger),
  );
  const artwork = new SteamArtwork(paths.steamRoot, paths.artworkRecords, { download: downloadStoreImage, crop });
  const testLogin = app.isPackaged ? undefined : process.env['EVERYLAUNCHER_TEST_LOGIN'];
  const details = new Details(paths.details, testLogin ? `${testLogin}/gog/artwork` : GOG_ENDPOINTS.artwork, {
    // The games database knows the games of EA and Ubisoft, but not by the ids found on disk.
    title: async (ref) => (ref.store === 'ea' || ref.store === 'ubisoft' ? (await stores.game(ref)).title : undefined),
    search: testLogin ? `${testLogin}/steam/search` : STEAM_SEARCH,
  });
  /** The store's own pictures, or else those from the games database. */
  const artworkOf = async (ref: GameRef): Promise<ArtworkUrls> => {
    const { artwork: own } = stores.get(ref.store);
    if (own) return own(ref);
    const { cover, hero } = await details.find(ref);
    return { tall: cover, wide: hero };
  };
  const heroOf = async (ref: GameRef) => (await details.find(ref)).hero ?? (await artworkOf(ref)).wide;
  const covers = new Covers(
    paths.covers,
    async (kind, ref, index) => {
      if (kind === 'hero') return heroOf(ref);
      if (kind !== 'art') return (await details.find(ref)).shots[index]?.[kind === 'thumb' ? 'small' : 'full'];
      const url = (await artworkOf(ref)).tall;
      // Epic's originals are huge, and it can resize them to twice the size of a card.
      return url && ref.store === 'epic' ? `${url}?w=360&h=480&resize=1` : url;
    },
    downloadStoreImage,
  );
  protocol.handle('cover', ({ url }) => covers.respond(url));
  const jobs = new JobManager((list) => {
    if (window && !window.isDestroyed()) window.webContents.send(JOBS_CHANGED, list);
  });
  onExit(() => jobs.cancelAll());

  const gameJob = async (kind: JobKind, ref: GameRef, work: (adapter: StoreAdapter, ctx: JobContext) => Promise<unknown>, after?: () => unknown) => {
    const adapter = stores.get(ref.store);
    const game = await stores.game(ref);
    return jobs.start({ kind, label: game.title, store: ref.store, game: ref }, (ctx) => work(adapter, ctx), after);
  };
  const syncJob = (ref: GameRef, choice?: SaveChoice) =>
    gameJob('sync', ref, async (adapter, ctx) => {
      const source = await adapter.saves?.(ref);
      if (!source) throw new AppError('unavailable', 'This game has no cloud saves.');
      await saves.sync(ref, source, choice, ctx);
    });
  const syncIfPlayed = async (ref: GameRef) => {
    if (await saves.isPending(ref)) await syncJob(ref);
  };
  /** Saves from games that Steam closed, or that were played offline. */
  const syncWaiting = async () => {
    for (const { ref, cloudSaves } of await saves.mark(await stores.library(false))) {
      if (cloudSaves === 'waiting') await syncJob(ref).catch(() => {}); // busy: that also ends with a sync
    }
  };
  let startupSync = true;
  const setupJob = async (kind: 'setup' | 'repair' | 'open', id: StoreId): Promise<string> => {
    const adapter = stores.get(id);
    const { setup } = adapter;
    if (!setup) throw new AppError('unavailable', `${adapter.name} does not need setup.`);
    let finished = false;
    const work = async (ctx: JobContext) => {
      await setup[kind === 'setup' ? 'install' : kind](ctx);
      finished = !ctx.signal.aborted;
    };
    // The next step after setting up is always to sign in, which happens in the client.
    return jobs.start({ kind, label: adapter.clientName, store: id }, work, () => {
      if (kind === 'setup' && finished) void setupJob('open', id).catch(() => {});
    });
  };

  const installedGames = async () => (await stores.library(false)).filter((game) => game.installed && !stores.get(game.ref.store).demo);

  /** EveryLauncher's own place in the Steam library. A problem with Steam does not undo the installation. */
  const addSelf = async (target: string): Promise<InstallResult> => {
    try {
      const { accountId, appId, name, added } = await steam.addLauncher(target, paths.app.menuEntry, paths.app.icon);
      await artwork.place(accountId, appId, await steamPictures()).catch(() => {}); // only pictures
      return { steam: added ? 'added' : 'present', ...(name !== 'EveryLauncher' && { oldName: name }) };
    } catch (error) {
      return { steam: 'failed', message: error instanceof AppError ? error.message : 'Something went wrong.' };
    }
  };

  return {
    'stores:list': () => stores.list(),
    'stores:status': (id) => stores.get(id).getStatus(),
    'stores:beginAuth': (id) => stores.get(id).auth.begin(),
    'stores:completeAuth': ({ store, code }) => stores.get(store).auth.complete({ code }),
    'stores:cancelAuth': async (id) => stores.get(id).auth.cancel?.(),
    'stores:signOut': async (id) => {
      await stores.get(id).auth.signOut();
      await Promise.all([covers.clear(id), details.clear(id)]);
    },
    'stores:setup': (id) => setupJob('setup', id),
    'stores:repair': (id) => setupJob('repair', id),
    'stores:open': (id) => setupJob('open', id),
    'library:list': async () => steam.mark(await saves.mark(await stores.library(false))),
    'library:refresh': async () => {
      const games = await steam.mark(await saves.mark(await stores.library(true)));
      if (startupSync) void syncWaiting().catch(() => {});
      startupSync = false;
      return games;
    },
    'library:get': (ref) => stores.game(ref),
    'library:details': async (ref) => {
      await stores.game(ref); // only for the user's own games
      if (stores.get(ref.store).demo) return { description: 'An invented game, shown because this store is still demo data.', developers: [], publishers: [], genres: [], modes: [], hero: false, screenshots: 0 };
      const found = await details.find(ref);
      return forPage(found, (await heroOf(ref).catch(() => undefined)) !== undefined);
    },
    'games:locations': () => storage.list(),
    'games:installInfo': async (ref) => {
      const info = await stores.get(ref.store).installInfo?.(ref);
      if (!info) throw new AppError('unavailable', 'This store installs games itself.');
      return info;
    },
    'games:install': async ({ ref, location, addOns }) => {
      const directory = location === undefined ? undefined : await storage.directory(location);
      return gameJob('install', ref, async (adapter, ctx) => {
        await adapter.install(ref, { directory, addOns }, ctx);
        const source = await adapter.saves?.(ref);
        if (source) await saves.afterInstall(ref, source);
      });
    },
    'games:addOns': async (ref) => (await stores.get(ref.store).addOns?.list(ref)) ?? [],
    'games:installAddOns': ({ ref, addOns }) =>
      gameJob('add-ons', ref, async (adapter, ctx) => {
        if (!adapter.addOns) throw new AppError('unavailable', 'This store installs add-ons itself.');
        await adapter.addOns.install(ref, addOns, ctx);
      }),
    'games:uninstallAddOn': ({ ref, addOn }) =>
      gameJob('remove-add-on', ref, async (adapter, ctx) => {
        await adapter.addOns?.uninstall(ref, addOn, ctx);
      }),
    'games:update': (ref) =>
      gameJob('update', ref, async (adapter, ctx) => {
        if (!adapter.update) throw new AppError('unavailable', 'This store updates games itself.');
        const source = await adapter.saves?.(ref);
        const update = () => adapter.update!(ref, ctx);
        await (source ? saves.duringUpdate(ref, source, update) : update());
      }),
    'games:discard': async (ref) => {
      if (jobs.isActive(ref)) throw new AppError('conflict', 'Cancel the download first.');
      await stores.get(ref.store).discard?.(ref);
    },
    'games:uninstall': (ref) =>
      gameJob('uninstall', ref, async (adapter, ctx) => {
        const source = await adapter.saves?.(ref);
        if (source) await saves.beforeUninstall(ref, source, ctx);
        ctx.stage?.(undefined);
        await adapter.uninstall(ref, ctx);
      }),
    'games:launch': ({ ref, saves: choice }) =>
      gameJob('launch', ref, (adapter, ctx) => play(adapter, ref, choice, ctx), () => void syncIfPlayed(ref).catch(() => {})),
    'games:syncSaves': ({ ref, saves: choice }) => syncJob(ref, choice),
    'games:saveBackups': async (ref) => {
      const source = await stores.get(ref.store).saves?.(ref);
      return source ? saves.backups(ref, source) : [];
    },
    'games:restoreSave': ({ ref, id }) =>
      gameJob('restore', ref, async (adapter, ctx) => {
        const source = await adapter.saves?.(ref);
        if (!source) throw new AppError('unavailable', 'Install this game first.');
        await saves.restore(ref, source, id, ctx);
      }),
    'jobs:list': async () => jobs.list(),
    'jobs:cancel': async (id) => jobs.cancel(id),
    'steam:accounts': () => steam.accounts(),
    'steam:selectAccount': (id) => steam.selectAccount(id),
    'steam:previewShortcuts': async () => steam.preview(await installedGames()),
    'steam:removeShortcut': (ref) => steam.remove(ref),
    'steam:keepShortcut': (ref) => steam.keep(ref),
    'steam:removeLeftovers': async () => steam.removeLeftovers(await installedGames()),
    'steam:applyRemovals': () => steam.applyRemovals(),
    'steam:addShortcut': async (ref) => {
      const game = await stores.game(ref);
      if (!game.installed || stores.get(ref.store).demo) throw new AppError('unavailable', 'Only installed games can be added to Steam.');
      await steam.add(game);
    },
    'steam:applyArtwork': async (ref) => {
      const [game, shortcut, key] = await Promise.all([stores.game(ref), steam.find(ref), config.artworkKey()]);
      if (!shortcut) throw new AppError('not-found', 'Add this game to Steam first.');
      const urls = await artworkOf(ref);
      return artwork.apply({ ...shortcut, title: game.title, urls }, key ? new SteamGridDb(key) : null);
    },
    'settings:get': () => config.settings(),
    'settings:setArtworkKey': (key) => config.setArtworkKey(key),
    'app:info': async () => ({ version: app.getVersion() }),
    'app:install': async () => {
      if (!launcher) throw new AppError('unavailable', 'Only the EveryLauncher AppImage can be installed.');
      await installApp(launcher, await readFile(iconFile), paths.app);
      return addSelf(paths.app.target);
    },
    'app:openInstalled': async () => {
      // Not `app.relaunch`: that passes on this AppImage's own environment, such as its library folders.
      app.releaseSingleInstanceLock();
      const started = spawn(paths.app.target, [], { detached: true, stdio: 'ignore', env: childEnv(process.env) });
      await once(started, 'spawn').catch(() => {
        app.requestSingleInstanceLock();
        throw new AppError('unavailable', 'It could not be opened. Start EveryLauncher from Steam or the application menu.');
      });
      started.unref();
      app.quit();
    },
    'app:addToSteam': async () => {
      if (!launcher || (await installView(launcher, paths.app))) throw new AppError('unavailable', 'Install EveryLauncher first: start the AppImage you downloaded and choose Install.');
      await writeMenuEntry(await readFile(iconFile), paths.app);
      return addSelf(paths.app.target);
    },
    'app:answer': async (choice) => answer?.(choice),
    'app:quit': async () => app.quit(),
    'app:restartDevice': async () => {
      const { code } = await run('systemctl', ['reboot'], { signal: AbortSignal.timeout(10_000) }).catch(() => ({ code: 1 }));
      if (code !== 0) throw new AppError('unavailable', 'It could not be restarted from here. Use Restart in the Steam menu.');
    },
  };
}

/** Brings the saves up to date, then plays. */
async function play(adapter: StoreAdapter, ref: GameRef, choice: SaveChoice | undefined, ctx: JobContext): Promise<void> {
  const source = await adapter.saves?.(ref);
  if (source) await saves.beforePlay(ref, source, choice, ctx);
  ctx.stage?.(undefined);
  await adapter.launch(ref, ctx);
}

let registered = false;
function openWindow(stores: StoreRegistry, view?: Parameters<typeof createWindow>[0]): void {
  if (!registered) {
    registerIpc(
      createHandlers(stores),
      (event) => event.senderFrame !== null && event.senderFrame === window?.webContents.mainFrame && event.senderFrame.url.startsWith(pageUrl),
    );
    registered = true;
  }
  window = createWindow(view);
}

/** Shows a question about saves and closes again. Null when the user backs out. */
async function askAboutSaves(stores: StoreRegistry, ref: GameRef, question: SaveQuestion): Promise<SaveChoice | 'retry' | null> {
  const { title } = await stores.game(ref);
  await app.whenReady();
  openWindow(stores, { saves: { title, question } });
  const asked = window!;
  const choice = await new Promise<SaveChoice | 'retry' | null>((resolve) => {
    answer = resolve;
    asked.once('closed', () => resolve(null));
  });
  if (!asked.isDestroyed()) {
    const closed = new Promise<void>((resolve) => asked.once('closed', () => resolve()));
    asked.destroy();
    await closed;
  }
  answer = undefined;
  return choice;
}

/** Plays one game without showing our own window, unless something needs the user. */
async function runGame(ref: GameRef | undefined): Promise<void> {
  const stores = new StoreRegistry(createStores());
  const abort = new AbortController();
  onExit(() => abort.abort());
  const ctx: JobContext = { signal: abort.signal, progress: () => {}, log: () => {} };
  try {
    if (!ref) throw new AppError('invalid-request', 'This Steam shortcut is not valid. Remove it and add the game again.');
    const adapter = stores.get(ref.store);
    let choice: SaveChoice | undefined;
    for (;;) {
      try {
        await play(adapter, ref, choice, ctx);
        break;
      } catch (error) {
        if (!(error instanceof SaveQuestionError) || abort.signal.aborted) throw error;
        const chosen = await askAboutSaves(stores, ref, error.question);
        if (chosen === null) return app.quit();
        choice = chosen === 'retry' ? undefined : chosen;
      }
    }
    // Anything that goes wrong here is tried again the next time the game or the app starts.
    const source = await adapter.saves?.(ref);
    if (source) await saves.sync(ref, source, undefined, ctx).catch(() => {});
  } catch (error) {
    // Steam can start a shortcut twice in a row; the first one is already playing.
    const running = error instanceof AppError && error.code === 'conflict';
    if (!abort.signal.aborted && !running) {
      await app.whenReady();
      return openWindow(stores, { failed: error instanceof AppError ? error.message : 'Something went wrong.' });
    }
  }
  app.quit();
}

app.on('window-all-closed', () => {
  if (!answer) app.quit(); // otherwise the game starts next
});
onExit(() => gameMode.endOverrideNow());
if (requested !== null) {
  void runGame(requested);
} else if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (window?.isMinimized()) window.restore();
    window?.focus();
  });
  void gameMode.endOverride();
  void app.whenReady().then(async () => {
    const install = await installView(launcher, paths.app);
    openWindow(new StoreRegistry(createStores()), install ? { install } : undefined);
  });
}
