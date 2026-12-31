export const STORE_IDS = ['epic', 'gog', 'amazon', 'ea', 'ubisoft'] as const;
export type StoreId = (typeof STORE_IDS)[number];

export interface GameRef {
  store: StoreId;
  id: string;
}

export interface Game {
  ref: GameRef;
  title: string;
  installed: boolean;
  /** An unfinished download exists that can be resumed or deleted. */
  partial?: boolean;
  sizeBytes?: number;
  /**
   * `unfinished`: an update was interrupted, so the game cannot be played until it is finished.
   * `add-ons`: the same for add-ons that were being installed, but those can also be deleted.
   */
  update?: 'available' | 'unfinished' | 'add-ons';
  /** How many add-ons the user owns that we can install. */
  addOns?: number;
  /** Has a shortcut in the selected Steam account. */
  inSteam?: boolean;
  /** That shortcut is removed the next time Steam starts, or as soon as it is closed. */
  leavingSteam?: boolean;
  /** Its saves are kept in the store's cloud. `waiting`: played since they were last synced. */
  cloudSaves?: 'on' | 'waiting';
  /** A picture is available at `cover://art/<store>/<id>`. */
  cover?: boolean;
}

/** What a game is about, for its page. Everything is optional, because small games are often not described. */
export interface GameDetails {
  description?: string;
  developers: string[];
  publishers: string[];
  genres: string[];
  modes: string[];
  /** YYYY-MM-DD */
  released?: string;
  /** Average of critics' reviews, 0..100. */
  score?: number;
  /** A wide picture is available at `cover://hero/<store>/<id>`. */
  hero: boolean;
  /** How many there are at `cover://shot/<store>/<id>/<n>`, and smaller at `cover://thumb/…`. */
  screenshots: number;
}

export interface StoreCapabilities {
  /** Can list owned games that are not installed. */
  ownedLibrary: boolean;
  /** `managed`: we drive it. `via-launcher`: the store's own client does. */
  install: 'managed' | 'via-launcher';
  uninstall: 'managed' | 'via-launcher';
  progress: boolean;
}

export interface StorageLocation {
  id: string;
  label: string;
  freeBytes: number;
}

export interface InstallInfo {
  downloadBytes: number;
  installBytes: number;
}

export interface AddOn {
  id: string;
  title: string;
  installed: boolean;
  /** Left out when the store could not say. */
  downloadBytes?: number;
  installBytes?: number;
}

export type StoreState = 'needs-setup' | 'signed-out' | 'ready' | 'busy' | 'error';

export interface StoreStatus {
  state: StoreState;
  message?: string;
}

export interface StoreInfo {
  id: StoreId;
  name: string;
  /** Name of the client the user sees, for example "EA App". */
  clientName: string;
  capabilities: StoreCapabilities;
  status: StoreStatus;
  /** True while the store is backed by fake data. */
  demo: boolean;
}

export type AuthStep =
  /** The store's own page, shown inside our window. Completing the auth call opens it. */
  | { kind: 'web'; instructions: string }
  | { kind: 'code'; instructions: string }
  | { kind: 'done' };

export type JobKind = 'install' | 'update' | 'uninstall' | 'launch' | 'setup' | 'repair' | 'open' | 'sync' | 'restore' | 'add-ons' | 'remove-add-on';
export type JobState = 'running' | 'done' | 'failed' | 'cancelled';

export interface Job {
  id: string;
  kind: JobKind;
  label: string;
  store: StoreId;
  game?: GameRef;
  state: JobState;
  /** 0..1, or undefined when progress is unknown. */
  progress?: number;
  /** What it is doing, when that is not obvious from its kind. */
  stage?: string;
  error?: string;
  /** It stopped because the user has to decide. */
  question?: SaveQuestion;
}

export interface SaveQuestion {
  /** `conflict`: both changed. `download`: the cloud has a newer save that could not be fetched. */
  problem: 'conflict' | 'download';
  /** When each was last changed, in ms. Left out when there is none to choose. */
  device?: number;
  cloud?: number;
}

export interface SaveBackup {
  id: string;
  /** When its newest file was changed, in ms. */
  saved: number;
  /** `played`: copied before or after playing. Otherwise where it was before it was replaced. */
  origin: 'played' | 'device' | 'cloud';
  /** The same as the save on this device. */
  current: boolean;
}

/** Which save to keep, or `skip` to play without syncing. */
export type SaveChoice = 'device' | 'cloud' | 'skip';

export interface SteamAccount {
  accountId: number;
  personaName: string;
}

export interface SteamAccounts {
  accounts: SteamAccount[];
  selectedId: number | null;
  /** How the selection was made; `none` means the user has to choose. */
  reason: 'saved' | 'most-recent' | 'timestamp' | 'only' | 'none';
}

export interface ShortcutPreview {
  accountId: number;
  steamRunning: boolean;
  total: number;
  ours: number;
  foreign: number;
  /** Titles that would be added. Nothing is written. */
  wouldAdd: string[];
  /** Titles of our shortcuts for games that are not installed, and of those that are waiting to be removed. */
  leftover: string[];
  waiting: string[];
}

export interface RemovedShortcuts {
  removed: number;
  /** Still there, because Steam is running. */
  waiting: number;
  /** Restarting the device removes those. */
  restartHelps: boolean;
}

export interface ArtworkResult {
  saved: number;
  /** Pictures left alone because someone else chose them. */
  kept: number;
  keyRejected: boolean;
}

export interface Settings {
  hasArtworkKey: boolean;
}

export interface AppInfo {
  version: string;
}

export interface InstallView {
  /** An older version is installed already. */
  update: boolean;
}

export interface InstallResult {
  /** Whether EveryLauncher itself is in the Steam library. */
  steam: 'added' | 'present' | 'failed';
  message?: string;
  /** What Steam calls it, when that is not our name. */
  oldName?: string;
}

export type ErrorCode =
  | 'invalid-request'
  | 'not-found'
  | 'conflict'
  | 'unavailable'
  | 'steam-running'
  | 'bad-file'
  | 'internal';

export interface AppErrorData {
  code: ErrorCode;
  message: string;
  retryable: boolean;
}

export type Result<T> = { ok: true; data: T } | { ok: false; error: AppErrorData };
