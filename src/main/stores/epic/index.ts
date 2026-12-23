import { rm } from 'node:fs/promises';
import { z } from 'zod';
import type { Game } from '../../../shared/domain';
import { gameRefSchema } from '../../../shared/ipc';
import { AppError } from '../../errors';
import { atomicWrite, readIfExists } from '../../runtime/fs';
import type { InstalledGame, StoreAdapter } from '../adapter';
import type { EpicInstalls } from './installs';
import type { Legendary } from './legendary';

const cacheSchema = z.array(z.object({ id: z.string(), title: z.string() }));
type Cache = z.infer<typeof cacheSchema>;

export interface EpicOptions {
  legendary: Legendary;
  installs: EpicInstalls;
  cacheFile: string;
  /** Shows Epic's sign-in page. Resolves to a one-time code, or null if the user cancelled. */
  login: { open(): Promise<string | null>; cancel(): void };
}

export function createEpicStore({ legendary, installs, cacheFile, login }: EpicOptions): StoreAdapter {
  let fetching: Promise<Cache> | undefined;

  const readCache = async (): Promise<Cache | null> => {
    const raw = await readIfExists(cacheFile);
    try {
      return raw && cacheSchema.parse(JSON.parse(raw.toString('utf8')));
    } catch {
      return null; // only a cache: fetch it again
    }
  };
  const fetchList = (): Promise<Cache> =>
    (fetching ??= (async () => {
      const games = (await legendary.list())
        .map(({ app_name: id, app_title: title }) => ({ id, title: title.trim() || id }))
        .filter(({ id }) => gameRefSchema.safeParse({ store: 'epic', id }).success);
      if (await legendary.isSignedIn()) await atomicWrite(cacheFile, JSON.stringify(games));
      return games;
    })().finally(() => (fetching = undefined)));
  const describe = async (games: Cache): Promise<Game[]> => {
    const [installed, partials] = await Promise.all([legendary.installed(), installs.partials()]);
    return games.map(({ id, title }) => ({
      ref: { store: 'epic', id },
      title,
      installed: id in installed,
      ...(installed[id] && { sizeBytes: installed[id].install_size }),
      ...(id in partials && !(id in installed) && { partial: true }),
    }));
  };
  const status = async () => ({ state: (await legendary.isSignedIn()) ? ('ready' as const) : ('signed-out' as const) });

  return {
    id: 'epic',
    name: 'Epic Games',
    clientName: 'Epic Games',
    demo: false,
    capabilities: { ownedLibrary: true, install: 'managed', uninstall: 'managed', launch: false, progress: true },
    getStatus: status,
    auth: {
      begin: async () => {
        await legendary.prepare();
        return { kind: 'web', instructions: 'Sign in with your Epic account below.' };
      },
      complete: async () => {
        const code = await login.open();
        if (code !== null && !(await legendary.signIn(code))) {
          throw new AppError('unavailable', 'Epic did not accept the sign-in. Try again.', true);
        }
        return status();
      },
      cancel: async () => login.cancel(),
      signOut: async () => {
        await legendary.signOut();
        await rm(cacheFile, { force: true });
      },
    },
    getLibrary: async ({ refresh }): Promise<Game[]> => {
      const cached = await readCache();
      let games = cached;
      if (refresh || !cached) {
        games = await fetchList().catch(async (error: unknown) => {
          // Offline: the last known list is better than none.
          if (cached && (await legendary.isSignedIn())) return cached;
          throw error;
        });
      }
      return describe(games ?? []);
    },
    scanInstalled: async () => (await describe((await readCache()) ?? [])).filter((game): game is InstalledGame => game.installed),
    installInfo: (ref) => legendary.installInfo(ref.id),
    install: async (ref, { directory }, ctx) => {
      const game = (await readCache())?.find(({ id }) => id === ref.id);
      if (!game) throw new AppError('not-found', 'That game is not in your library.');
      await installs.install(game.id, game.title, directory, ctx);
    },
    uninstall: (ref) => installs.uninstall(ref.id),
    discard: (ref) => installs.discard(ref.id),
    launch: () => Promise.reject(new AppError('unavailable', 'Playing Epic games is not available yet.')),
  };
}
