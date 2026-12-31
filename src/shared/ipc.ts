import { z } from 'zod';
import type {
  AddOn, AppInfo, ArtworkResult, AuthStep, Game, GameDetails, InstallInfo, InstallResult, Job, RemovedShortcuts, Result, SaveBackup, Settings, ShortcutPreview, SteamAccounts, StorageLocation, StoreInfo,
  StoreStatus,
} from './domain';
import { STORE_IDS } from './domain';

const none = z.undefined();
const store = z.enum(STORE_IDS);
/** Strict: ids become process arguments later, so no leading dash, spaces or path separators. */
const gameId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/);
export const gameRefSchema = z.strictObject({ store, id: gameId });
const addOnIds = z.array(gameId).max(500);

const withSaves = z.strictObject({ ref: gameRefSchema, saves: z.enum(['device', 'cloud', 'skip']).optional() });

/** Request schemas. Main validates every payload against these. */
export const requests = {
  'stores:list': none,
  'stores:status': store,
  'stores:beginAuth': store,
  'stores:completeAuth': z.strictObject({ store, code: z.string().trim().max(4096).optional() }),
  'stores:cancelAuth': store,
  'stores:signOut': store,
  'stores:setup': store,
  'stores:repair': store,
  /** Shows the store's own client. */
  'stores:open': store,
  'library:list': none,
  'library:refresh': none,
  'library:get': gameRefSchema,
  'library:details': gameRefSchema,
  'games:locations': none,
  'games:installInfo': gameRefSchema,
  /** The location is only omitted when resuming, or when the store's own client installs. */
  'games:install': z.strictObject({ ref: gameRefSchema, location: z.string().regex(/^[a-z0-9-]{1,40}$/).optional(), addOns: addOnIds.optional() }),
  'games:addOns': gameRefSchema,
  /** Also finishes those that were interrupted, so the list can be empty. */
  'games:installAddOns': z.strictObject({ ref: gameRefSchema, addOns: addOnIds }),
  'games:uninstallAddOn': z.strictObject({ ref: gameRefSchema, addOn: gameId }),
  'games:update': gameRefSchema,
  'games:discard': gameRefSchema,
  'games:uninstall': gameRefSchema,
  'games:launch': withSaves,
  'games:syncSaves': withSaves,
  'games:saveBackups': gameRefSchema,
  /** The id becomes a folder name. */
  'games:restoreSave': z.strictObject({ ref: gameRefSchema, id: z.string().regex(/^[0-9TZ.-]{24}-(played|device|cloud)$/) }),
  'jobs:list': none,
  'jobs:cancel': z.uuid(),
  'steam:accounts': none,
  'steam:selectAccount': z.int().positive().max(0xffffffff),
  'steam:previewShortcuts': none,
  'steam:addShortcut': gameRefSchema,
  /** Waits until Steam is closed. */
  'steam:removeShortcut': gameRefSchema,
  'steam:keepShortcut': gameRefSchema,
  /** The same for every game that is not installed. */
  'steam:removeLeftovers': none,
  /** Removes what is waiting, if Steam is closed. */
  'steam:applyRemovals': none,
  'steam:applyArtwork': gameRefSchema,
  'settings:get': none,
  'settings:setArtworkKey': z.string().trim().max(256),
  'app:info': none,
  /** Copies the AppImage to its place and adds it to Steam. */
  'app:install': none,
  'app:openInstalled': none,
  /** Adds EveryLauncher itself to Steam, or gives the shortcut it has our pictures. */
  'app:addToSteam': none,
  /** Answers the question shown when a game was started from Steam. */
  'app:answer': z.enum(['device', 'cloud', 'skip', 'retry']),
  'app:quit': none,
  'app:restartDevice': none,
} as const;

export type Channel = keyof typeof requests;
export type Request<C extends Channel> = z.output<(typeof requests)[C]>;

export interface Responses {
  'stores:list': StoreInfo[];
  'stores:status': StoreStatus;
  'stores:beginAuth': AuthStep;
  'stores:completeAuth': StoreStatus;
  'stores:cancelAuth': void;
  'stores:signOut': void;
  'stores:setup': string;
  'stores:repair': string;
  'stores:open': string;
  'library:list': Game[];
  'library:refresh': Game[];
  'library:get': Game;
  'library:details': GameDetails;
  'games:locations': StorageLocation[];
  'games:installInfo': InstallInfo;
  'games:install': string;
  'games:addOns': AddOn[];
  'games:installAddOns': string;
  'games:uninstallAddOn': string;
  'games:update': string;
  'games:discard': void;
  'games:uninstall': string;
  'games:launch': string;
  'games:syncSaves': string;
  'games:saveBackups': SaveBackup[];
  'games:restoreSave': string;
  'jobs:list': Job[];
  'jobs:cancel': void;
  'steam:accounts': SteamAccounts;
  'steam:selectAccount': SteamAccounts;
  'steam:previewShortcuts': ShortcutPreview;
  'steam:addShortcut': void;
  'steam:removeShortcut': RemovedShortcuts;
  'steam:keepShortcut': void;
  'steam:removeLeftovers': RemovedShortcuts;
  'steam:applyRemovals': RemovedShortcuts;
  'steam:applyArtwork': ArtworkResult;
  'settings:get': Settings;
  'settings:setArtworkKey': Settings;
  'app:info': AppInfo;
  'app:install': InstallResult;
  'app:openInstalled': void;
  'app:addToSteam': InstallResult;
  'app:answer': void;
  'app:quit': void;
  'app:restartDevice': void;
}

export const JOBS_CHANGED = 'jobs:changed';

type Call<C extends Channel> = Request<C> extends undefined
  ? () => Promise<Result<Responses[C]>>
  : (request: Request<C>) => Promise<Result<Responses[C]>>;

/** The complete surface the renderer can see. Job-starting calls resolve to a job id. */
export interface EveryLauncherApi {
  stores: {
    list: Call<'stores:list'>;
    status: Call<'stores:status'>;
    beginAuth: Call<'stores:beginAuth'>;
    completeAuth: Call<'stores:completeAuth'>;
    cancelAuth: Call<'stores:cancelAuth'>;
    signOut: Call<'stores:signOut'>;
    setup: Call<'stores:setup'>;
    repair: Call<'stores:repair'>;
    open: Call<'stores:open'>;
  };
  library: { list: Call<'library:list'>; refresh: Call<'library:refresh'>; get: Call<'library:get'>; details: Call<'library:details'> };
  games: {
    locations: Call<'games:locations'>;
    installInfo: Call<'games:installInfo'>;
    install: Call<'games:install'>;
    addOns: Call<'games:addOns'>;
    installAddOns: Call<'games:installAddOns'>;
    uninstallAddOn: Call<'games:uninstallAddOn'>;
    update: Call<'games:update'>;
    discard: Call<'games:discard'>;
    uninstall: Call<'games:uninstall'>;
    launch: Call<'games:launch'>;
    syncSaves: Call<'games:syncSaves'>;
    saveBackups: Call<'games:saveBackups'>;
    restoreSave: Call<'games:restoreSave'>;
  };
  jobs: {
    list: Call<'jobs:list'>;
    cancel: Call<'jobs:cancel'>;
    /** Returns the unsubscribe function. */
    onChanged(listener: (jobs: Job[]) => void): () => void;
  };
  steam: {
    accounts: Call<'steam:accounts'>;
    selectAccount: Call<'steam:selectAccount'>;
    previewShortcuts: Call<'steam:previewShortcuts'>;
    addShortcut: Call<'steam:addShortcut'>;
    removeShortcut: Call<'steam:removeShortcut'>;
    keepShortcut: Call<'steam:keepShortcut'>;
    removeLeftovers: Call<'steam:removeLeftovers'>;
    applyRemovals: Call<'steam:applyRemovals'>;
    applyArtwork: Call<'steam:applyArtwork'>;
  };
  /** The artwork key is write-only: the renderer only learns whether one is set. */
  settings: { get: Call<'settings:get'>; setArtworkKey: Call<'settings:setArtworkKey'> };
  app: {
    info: Call<'app:info'>;
    install: Call<'app:install'>;
    openInstalled: Call<'app:openInstalled'>;
    addToSteam: Call<'app:addToSteam'>;
    answer: Call<'app:answer'>;
    quit: Call<'app:quit'>;
    restartDevice: Call<'app:restartDevice'>;
  };
}
