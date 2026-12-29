import type { Game, GameRef, Job, RemovedShortcuts, Result, SaveChoice, StoreInfo } from '../../shared/domain';

export const api = window.everylauncher;

export async function unwrap<T>(result: Promise<Result<T>>): Promise<T> {
  const value = await result;
  if (value.ok) return value.data;
  throw new Error(value.error.message);
}

export type Load<T> = { state: 'loading' } | { state: 'error'; message: string } | { state: 'ready'; data: T };

export const sameGame = (a: GameRef | undefined, b: GameRef | undefined) => !!a && !!b && a.store === b.store && a.id === b.id;

const ENDED = { done: 'finished', failed: 'failed', cancelled: 'cancelled', running: '' } as const;
export const KIND = { install: 'Install', update: 'Update', uninstall: 'Uninstall', launch: 'Launch', setup: 'Setup', repair: 'Repair', open: 'Open', sync: 'Save sync', restore: 'Save restore', 'add-ons': 'Add-on install', 'remove-add-on': 'Add-on removal' } as const;

class AppState {
  stores = $state.raw<Load<StoreInfo[]>>({ state: 'loading' });
  library = $state.raw<Load<Game[]>>({ state: 'loading' });
  jobs = $state.raw<Job[]>([]);
  /** Game whose install prompt is open. */
  installing = $state.raw<Game>();
  /** Ended job that needs a decision about saves. */
  asking = $state.raw<Job>();
  /** Shortcuts can be removed by restarting the device. */
  restarting = $state(false);
  toast = $state('');
  private toastTimer: ReturnType<typeof setTimeout> | undefined;

  store(id: string): StoreInfo | undefined {
    return this.stores.state === 'ready' ? this.stores.data.find((s) => s.id === id) : undefined;
  }

  activeJob(ref: GameRef): Job | undefined {
    return this.jobs.find((job) => job.state === 'running' && sameGame(job.game, ref));
  }

  async reload(refresh = false): Promise<void> {
    const load = async <T>(result: Promise<Result<T>>): Promise<Load<T>> => {
      try {
        return { state: 'ready', data: await unwrap(result) };
      } catch (error) {
        return { state: 'error', message: (error as Error).message };
      }
    };
    [this.stores, this.library] = await Promise.all([
      load(api.stores.list()),
      load(refresh ? api.library.refresh() : api.library.list()),
    ]);
  }

  /** Runs a call and shows its error, if any, as a message. */
  async attempt<T>(result: Promise<Result<T>>): Promise<T | undefined> {
    try {
      return await unwrap(result);
    } catch (error) {
      this.notify((error as Error).message);
      return undefined;
    }
  }

  /** Carries on with what the question interrupted. */
  answer(choice?: SaveChoice): void {
    const { game: ref, kind } = this.asking!;
    this.asking = undefined;
    if (ref) void this.attempt((kind === 'launch' ? api.games.launch : api.games.syncSaves)({ ref, ...(choice && { saves: choice }) }));
  }

  /** Tells what happened to shortcuts that were to be removed. */
  async removed(request: Promise<Result<RemovedShortcuts>>, explain = true): Promise<void> {
    const result = await this.attempt(request);
    if (!result) return;
    if (result.removed > 0) {
      this.notify(result.removed === 1 ? 'Removed 1 shortcut from Steam' : `Removed ${result.removed} shortcuts from Steam`);
      await this.reload();
    } else if (explain) {
      if (result.waiting > 0 && result.restartHelps) this.restarting = true;
      else this.notify(result.waiting > 0 ? 'Will be removed the next time EveryLauncher opens without Steam' : 'There is nothing to remove');
      await this.reload();
    }
  }

  notify(message: string): void {
    this.toast = message;
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => (this.toast = ''), 4000);
  }

  start(): () => void {
    // Show the saved library at once, then look for new games.
    void this.reload().then(() => this.reload(true));
    void this.removed(api.steam.applyRemovals(), false);
    void unwrap(api.jobs.list()).then((jobs) => (this.jobs = jobs), () => {});
    return api.jobs.onChanged((jobs) => {
      // Quick jobs can finish before we ever see them running, so look for newly finished ones.
      const known = new Set(this.jobs.filter((job) => job.state !== 'running').map((job) => job.id));
      const ended = jobs.filter((job) => job.state !== 'running' && !known.has(job.id));
      this.jobs = jobs;
      if (ended.length === 0) return;
      const job = ended[ended.length - 1]!;
      const closed = (job.kind === 'launch' || job.kind === 'open') && job.state !== 'failed';
      this.asking = ended.findLast((j) => j.question) ?? this.asking;
      if (!closed && !job.question) this.notify(`${job.label}: ${KIND[job.kind].toLowerCase()} ${ENDED[job.state]}${job.error ? `. ${job.error}` : ''}`);
      void this.reload();
    });
  }
}

export const app = new AppState();

/** A steady color for games without a picture. */
export const hueOf = (title: string) => [...title].reduce((sum, c) => (sum * 31 + c.charCodeAt(0)) % 360, 7);
export const pictureUrl = (kind: 'art' | 'hero' | 'shot' | 'thumb', { store, id }: GameRef, index = 0) => `cover://${kind}/${store}/${encodeURIComponent(id)}${index ? `/${index}` : ''}`;

const GB = 1024 ** 3;
export const formatSize = (bytes: number) =>
  bytes >= 100 * GB ? `${Math.round(bytes / GB)} GB` : bytes >= GB ? `${(bytes / GB).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`;

/** What A or X does for a game, following the store's capabilities. Undefined until its store has loaded. */
export function primaryAction(game: Game): { label: string; run: () => unknown } | undefined {
  const store = app.store(game.ref.store);
  if (!store) return undefined;
  const { capabilities, clientName } = store;
  if (game.update === 'unfinished') return { label: 'Finish update', run: () => app.attempt(api.games.update(game.ref)) };
  if (game.update === 'add-ons') return { label: 'Finish add-ons', run: () => app.attempt(api.games.installAddOns({ ref: game.ref, addOns: [] })) };
  if (game.installed) return { label: 'Play', run: () => app.attempt(api.games.launch({ ref: game.ref })) };
  if (capabilities.install === 'via-launcher') return { label: `Open ${clientName} to install`, run: () => app.attempt(api.stores.open(game.ref.store)) };
  const install = () => app.attempt(api.games.install({ ref: game.ref }));
  if (game.partial) return { label: 'Resume install', run: install };
  return { label: 'Install', run: () => (app.installing = game) };
}
