import type { Game, GameRef, StoreId, StoreInfo } from '../../shared/domain';
import { AppError } from '../errors';
import type { StoreAdapter } from './adapter';

export class StoreRegistry {
  private readonly adapters: ReadonlyMap<StoreId, StoreAdapter>;

  constructor(adapters: readonly StoreAdapter[]) {
    this.adapters = new Map(adapters.map((adapter) => [adapter.id, adapter]));
  }

  get(id: StoreId): StoreAdapter {
    const adapter = this.adapters.get(id);
    if (!adapter) throw new AppError('not-found', 'That store is not available.');
    return adapter;
  }

  list(): Promise<StoreInfo[]> {
    return Promise.all(
      [...this.adapters.values()].map(async (adapter) => ({
        id: adapter.id,
        name: adapter.name,
        clientName: adapter.clientName,
        capabilities: adapter.capabilities,
        demo: adapter.demo,
        // One broken store must not hide the others.
        status: await adapter.getStatus().catch(() => ({ state: 'error' as const, message: 'Status check failed.' })),
      })),
    );
  }

  async library(refresh: boolean): Promise<Game[]> {
    const infos = await this.list();
    const ready = infos.filter(({ status }) => status.state === 'ready').map(({ id }) => this.get(id));
    if (ready.length === 0 && infos.some(({ status }) => status.state === 'error')) {
      throw new AppError('unavailable', 'A store is not responding.', true);
    }
    const lists = await Promise.allSettled(ready.map((adapter) => adapter.getLibrary({ refresh })));
    const loaded = lists.filter((list) => list.status === 'fulfilled');
    const failed = lists.find((list) => list.status === 'rejected');
    if (failed && lists.length === 1 && failed.reason instanceof AppError) throw failed.reason;
    if (lists.length > 0 && loaded.length === 0) throw new AppError('unavailable', 'No store library could be loaded.', true);
    return loaded.flatMap((list) => list.value).sort((a, b) => a.title.localeCompare(b.title));
  }

  async game(ref: GameRef): Promise<Game> {
    const games = await this.get(ref.store).getLibrary({ refresh: false });
    const game = games.find((g) => g.ref.id === ref.id);
    if (!game) throw new AppError('not-found', 'That game is not in your library.');
    return game;
  }
}
