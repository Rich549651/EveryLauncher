import { contextBridge, ipcRenderer } from 'electron';
import type { Job, Result } from '../shared/domain';
import type { Channel, EveryLauncherApi, Request, Responses } from '../shared/ipc';

const call =
  <C extends Channel>(channel: C) =>
  (request?: Request<C>): Promise<Result<Responses[C]>> =>
    ipcRenderer.invoke(channel, request);

const JOBS_CHANGED: typeof import('../shared/ipc').JOBS_CHANGED = 'jobs:changed';

const api: EveryLauncherApi = {
  stores: {
    list: call('stores:list'),
    status: call('stores:status'),
    beginAuth: call('stores:beginAuth'),
    completeAuth: call('stores:completeAuth'),
    cancelAuth: call('stores:cancelAuth'),
    signOut: call('stores:signOut'),
    setup: call('stores:setup'),
    repair: call('stores:repair'),
    open: call('stores:open'),
  },
  library: { list: call('library:list'), refresh: call('library:refresh'), get: call('library:get'), details: call('library:details') },
  games: {
    locations: call('games:locations'),
    installInfo: call('games:installInfo'),
    install: call('games:install'),
    addOns: call('games:addOns'),
    installAddOns: call('games:installAddOns'),
    uninstallAddOn: call('games:uninstallAddOn'),
    update: call('games:update'),
    discard: call('games:discard'),
    uninstall: call('games:uninstall'), launch: call('games:launch'), syncSaves: call('games:syncSaves'),
    saveBackups: call('games:saveBackups'), restoreSave: call('games:restoreSave'),
  },
  jobs: {
    list: call('jobs:list'),
    cancel: call('jobs:cancel'),
    onChanged(listener) {
      const handler = (_event: unknown, jobs: Job[]) => listener(jobs);
      ipcRenderer.on(JOBS_CHANGED, handler);
      return () => ipcRenderer.removeListener(JOBS_CHANGED, handler);
    },
  },
  steam: {
    accounts: call('steam:accounts'),
    selectAccount: call('steam:selectAccount'),
    previewShortcuts: call('steam:previewShortcuts'),
    addShortcut: call('steam:addShortcut'),
    removeShortcut: call('steam:removeShortcut'),
    keepShortcut: call('steam:keepShortcut'),
    removeLeftovers: call('steam:removeLeftovers'),
    applyRemovals: call('steam:applyRemovals'),
    applyArtwork: call('steam:applyArtwork'),
  },
  settings: { get: call('settings:get'), setArtworkKey: call('settings:setArtworkKey') },
  app: {
    info: call('app:info'),
    install: call('app:install'),
    openInstalled: call('app:openInstalled'),
    addToSteam: call('app:addToSteam'),
    answer: call('app:answer'),
    quit: call('app:quit'),
    restartDevice: call('app:restartDevice'),
  },
};

contextBridge.exposeInMainWorld('everylauncher', api);
