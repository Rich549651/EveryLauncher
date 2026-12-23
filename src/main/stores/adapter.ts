import type { AuthStep, Game, GameRef, StoreCapabilities, StoreId, StoreStatus } from '../../shared/domain';

export interface JobContext {
  signal: AbortSignal;
  /** 0..1 */
  progress(value: number): void;
  log(line: string): void;
}

export interface InstalledGame extends Game {
  installed: true;
}

export interface InstallOptions {
  /** Library folder; the adapter's default when omitted. */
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
  install(ref: GameRef, options: InstallOptions, ctx: JobContext): Promise<void>;
  uninstall(ref: GameRef, ctx: JobContext): Promise<void>;
  launch(ref: GameRef, ctx: JobContext): Promise<LaunchResult>;
  /** Only for stores that run a Windows client in a Proton prefix. */
  setup?: { install(ctx: JobContext): Promise<void>; repair(ctx: JobContext): Promise<void> };
}
