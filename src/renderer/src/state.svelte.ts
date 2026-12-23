import type { Game, GameRef, Job, Result, StoreInfo } from '../../shared/domain';

export const api = window.everylauncher;

export async function unwrap<T>(result: Promise<Result<T>>): Promise<T> {
  const value = await result;
  if (value.ok) return value.data;
  throw new Error(value.error.message);
}

export type Load<T> = { state: 'loading' } | { state: 'error'; message: string } | { state: 'ready'; data: T };

export const sameGame = (a: GameRef | undefined, b: GameRef | undefined) => !!a && !!b && a.store === b.store && a.id === b.id;

const ENDED = { done: 'finished', failed: 'failed', cancelled: 'cancelled', running: '' } as const;
export const KIND = { install: 'Install', uninstall: 'Uninstall', launch: 'Launch', setup: 'Setup', repair: 'Repair' } as const;

class AppState {
  stores = $state.raw<Load<StoreInfo[]>>({ state: 'loading' });
  library = $state.raw<Load<Game[]>>({ state: 'loading' });
  jobs = $state.raw<Job[]>([]);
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

  notify(message: string): void {
    this.toast = message;
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => (this.toast = ''), 4000);
  }

  start(): () => void {
    // Show the saved library at once, then look for new games.
    void this.reload().then(() => this.reload(true));
    void unwrap(api.jobs.list()).then((jobs) => (this.jobs = jobs), () => {});
    return api.jobs.onChanged((jobs) => {
      const ended = jobs.filter((job) => job.state !== 'running' && this.jobs.some((old) => old.id === job.id && old.state === 'running'));
      this.jobs = jobs;
      if (ended.length === 0) return;
      const job = ended[ended.length - 1]!;
      this.notify(`${job.label}: ${KIND[job.kind].toLowerCase()} ${ENDED[job.state]}${job.error ? `. ${job.error}` : ''}`);
      void this.reload();
    });
  }
}

export const app = new AppState();

/** What A or X does for a game, following the store's capabilities. */
export function primaryAction(game: Game): { label: string; run: () => Promise<unknown> } | undefined {
  const store = app.store(game.ref.store);
  if (store?.capabilities.install === 'unavailable') return undefined;
  if (game.installed) return { label: 'Play', run: () => app.attempt(api.games.launch(game.ref)) };
  const label = store?.capabilities.install === 'via-launcher' ? `Open ${store.clientName} to install` : 'Install';
  return { label, run: () => app.attempt(api.games.install(game.ref)) };
}
