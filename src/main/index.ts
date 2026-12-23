import { app, type BrowserWindow } from 'electron';
import type { GameRef, JobKind, StoreId, StoreState } from '../shared/domain';
import { JOBS_CHANGED } from '../shared/ipc';
import { ConfigStore } from './config/store';
import { AppError } from './errors';
import { registerIpc, type Handlers } from './ipc/register';
import { resolvePaths } from './paths';
import { JobManager } from './runtime/jobs';
import { Ledger } from './steam/shortcuts/ledger';
import { SteamService } from './steam/shortcuts/service';
import type { StoreAdapter, JobContext } from './stores/adapter';
import { createMockStores } from './stores/mock';
import { StoreRegistry } from './stores/registry';
import { createWindow, pageUrl } from './window';

const paths = resolvePaths(process.env);
app.setPath('userData', paths.electron); // also scopes the single-instance lock

let window: BrowserWindow | null = null;

/** Lets tests start the demo Epic store signed out or failing. */
function demoState(value: string | undefined): StoreState {
  return value === 'signed-out' || value === 'error' ? value : 'ready';
}

function createHandlers(): Handlers {
  const config = new ConfigStore(paths.config);
  const stores = new StoreRegistry(createMockStores(demoState(process.env['EVERYLAUNCHER_DEMO_STATE'])));
  const steam = new SteamService(paths.steamRoot, paths.shims, config, new Ledger(paths.ledger));
  const jobs = new JobManager((list) => {
    if (window && !window.isDestroyed()) window.webContents.send(JOBS_CHANGED, list);
  });
  app.on('before-quit', () => jobs.cancelAll());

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
    'stores:signOut': (id) => stores.get(id).auth.signOut(),
    'stores:setup': (id) => setupJob('setup', id),
    'stores:repair': (id) => setupJob('repair', id),
    'library:list': () => stores.library(false),
    'library:refresh': () => stores.library(true),
    'library:get': (ref) => stores.game(ref),
    'games:install': (ref) => gameJob('install', ref, (adapter, ctx) => adapter.install(ref, {}, ctx)),
    'games:uninstall': (ref) => gameJob('uninstall', ref, (adapter, ctx) => adapter.uninstall(ref, ctx)),
    'games:launch': (ref) => gameJob('launch', ref, (adapter, ctx) => adapter.launch(ref, ctx)),
    'jobs:list': async () => jobs.list(),
    'jobs:cancel': async (id) => jobs.cancel(id),
    'steam:accounts': () => steam.accounts(),
    'steam:selectAccount': (id) => steam.selectAccount(id),
    'steam:previewShortcuts': async () => steam.preview((await stores.library(false)).filter((game) => game.installed)),
    'settings:get': () => config.settings(),
    'settings:setArtworkKey': (key) => config.setArtworkKey(key),
    'app:info': async () => ({ version: app.getVersion() }),
    'app:quit': async () => app.quit(),
  };
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (window?.isMinimized()) window.restore();
    window?.focus();
  });
  app.on('window-all-closed', () => app.quit());
  void app.whenReady().then(() => {
    registerIpc(
      createHandlers(),
      (event) => event.senderFrame !== null && event.senderFrame === window?.webContents.mainFrame && event.senderFrame.url.startsWith(pageUrl),
    );
    window = createWindow();
  });
}
