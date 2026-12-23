import { rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { Game } from '../../../shared/domain';
import { gameRefSchema } from '../../../shared/ipc';
import { AppError } from '../../errors';
import { atomicWrite, readIfExists } from '../../runtime/fs';
import type { Proton } from '../../runtime/proton';
import type { InstalledGame, StoreAdapter } from '../adapter';
import type { EpicInstalls } from './installs';
import type { Legendary } from './legendary';

const cacheSchema = z.array(z.object({ id: z.string(), title: z.string(), tall: z.string().optional(), wide: z.string().optional() }));
type Cache = z.infer<typeof cacheSchema>;

export interface EpicOptions {
  legendary: Legendary;
  installs: EpicInstalls;
  proton: Proton;
  cacheFile: string;
  /** Shows Epic's sign-in page. Resolves to a one-time code, or null if the user cancelled. */
  login: { open(): Promise<string | null>; cancel(): void };
}

export function createEpicStore({ legendary, installs, proton, cacheFile, login }: EpicOptions): StoreAdapter {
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
        .map(({ app_name: id, app_title: title, metadata }) => {
          const image = (type: string) => metadata.keyImages.find((i) => i.type === type)?.url;
          return { id, title: title.trim() || id, tall: image('DieselGameBoxTall'), wide: image('DieselGameBox') };
        })
        .filter(({ id }) => gameRefSchema.safeParse({ store: 'epic', id }).success);
      if (await legendary.isSignedIn()) await atomicWrite(cacheFile, JSON.stringify(games));
      return games;
    })().finally(() => (fetching = undefined)));
  const describe = async (games: Cache): Promise<Game[]> => {
    const [installed, partials] = await Promise.all([legendary.installed(), installs.partials()]);
    return games.map(({ id, title, tall }) => ({
      ref: { store: 'epic', id },
      title,
      installed: id in installed,
      ...(tall && { cover: true }),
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
    capabilities: { ownedLibrary: true, install: 'managed', uninstall: 'managed', progress: true },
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
    artwork: async ({ id }) => {
      const { tall, wide } = (await readCache())?.find((game) => game.id === id) ?? {};
      return { ...(tall && { tall }), ...(wide && { wide }) };
    },
    installInfo: (ref) => legendary.installInfo(ref.id),
    install: async (ref, { directory }, ctx) => {
      const game = (await readCache())?.find(({ id }) => id === ref.id);
      if (!game) throw new AppError('not-found', 'That game is not in your library.');
      await installs.install(game.id, game.title, directory, ctx);
    },
    uninstall: (ref) => installs.uninstall(ref.id),
    discard: (ref) => installs.discard(ref.id),
    launch: async ({ id }, ctx) => {
      const game = (await legendary.installed())[id];
      if (!game) throw new AppError('not-found', 'That game is not installed.');
      if (!(await stat(game.install_path).catch(() => null))) {
        throw new AppError('unavailable', "The game's files are missing. If it is on another drive, connect that first.", true);
      }
      const details = await legendary.launchDetails(id, ctx.signal);
      const exitCode = await proton.launch(
        {
          store: 'epic',
          id,
          exe: join(details.game_directory, details.game_executable),
          args: [...details.game_parameters, ...details.user_parameters, ...details.egl_parameters],
          cwd: details.working_directory,
          installPath: details.game_directory,
          env: details.environment,
        },
        ctx,
      );
      return { exitCode };
    },
  };
}
