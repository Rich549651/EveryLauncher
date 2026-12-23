/** One game's saves, on this device and in its store's cloud. */
export interface SaveSource {
  /** Saves of one account must not silently end up in another. */
  account: string;
  /** Uninstalling the game deletes its saves too. */
  removedWithGame: boolean;
  /** Resolved each time, because it can depend on folders the game or Proton creates later. */
  folder(): Promise<string>;
  /** Whether a file in the folder, given by its relative path, is part of the save. */
  matches(path: string): boolean;
  /** Makes the place for the folder ready, before saves are written to a game that never ran. */
  prepare(signal: AbortSignal): Promise<void>;
  /** Names every version in the cloud. Fails when the cloud cannot be reached. */
  versions(signal: AbortSignal): Promise<string[]>;
  /** Copies the newest cloud version into `transfer`, which is empty. */
  download(transfer: string, signal: AbortSignal): Promise<void>;
  /** Stores everything in `transfer` as the newest cloud version. */
  upload(transfer: string, signal: AbortSignal): Promise<void>;
  /** Refuses while the game runs, and keeps it from starting meanwhile. */
  exclusive<T>(work: () => Promise<T>): Promise<T>;
}
