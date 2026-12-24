import type { SaveSource } from '../saves/source';
import type { ArtworkUrls } from '../artwork/images';
import type { AuthStep, Game, GameRef, InstallInfo, StoreCapabilities, StoreId, StoreStatus } from '../../shared/domain';

export interface JobContext {
  signal: AbortSignal;
  /** 0..1 */
  progress(value: number): void;
  log(line: string): void;
  /** Says what a long step is doing. */
  stage?(text: string | undefined): void;
}

export interface InstalledGame extends Game {
  installed: true;
}

export interface InstallOptions {
  /** Folder to install under. Omitted when resuming or when the store's client decides. */
  directory?: string;
}

export interface LaunchResult {
  exitCode: number | null;
}

/** Everything the app needs from a storefront. The UI reads `capabilities`, never store names. */
export interface StoreAdapter {
  readonly id: StoreId;
  readonly name: string;
  readonly clientName: string;
  readonly demo: boolean;
  readonly capabilities: StoreCapabilities;
  getStatus(): Promise<StoreStatus>;
  auth: {
    begin(): Promise<AuthStep>;
    complete(input: { code?: string }): Promise<StoreStatus>;
    /** Ends a pending `complete` early, as if the user had closed the page. */
    cancel?(): Promise<void>;
    signOut(): Promise<void>;
  };
  getLibrary(options: { refresh: boolean }): Promise<Game[]>;
  scanInstalled(): Promise<InstalledGame[]>;
  /** Remembered once found, so it works offline. */
  artwork?(ref: GameRef): Promise<ArtworkUrls>;
  /** Sizes for the install prompt. Only for stores with managed installs. */
  installInfo?(ref: GameRef): Promise<InstallInfo>;
  install(ref: GameRef, options: InstallOptions, ctx: JobContext): Promise<void>;
  /** Installs a newer version, or finishes an interrupted update. */
  update?(ref: GameRef, ctx: JobContext): Promise<void>;
  /** Deletes an unfinished download. */
  discard?(ref: GameRef): Promise<void>;
  uninstall(ref: GameRef, ctx: JobContext): Promise<void>;
  launch(ref: GameRef, ctx: JobContext): Promise<LaunchResult>;
  /** Null when the game has no cloud saves or is not installed. */
  saves?(ref: GameRef): Promise<SaveSource | null>;
  /** Only for stores that run a Windows client in a Proton prefix. */
  setup?: {
    install(ctx: JobContext): Promise<void>;
    repair(ctx: JobContext): Promise<void>;
    /** Shows the client, and resolves when it has closed. */
    open(ctx: JobContext): Promise<void>;
  };
}
