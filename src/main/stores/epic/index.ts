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
import { saveFilter, saveFolder, saveRulesSchema } from './saves';

const cacheSchema = z.array(z.object({ id: z.string(), title: z.string(), version: z.string().optional(), tall: z.string().optional(), wide: z.string().optional(), saves: saveRulesSchema.optional() }));
type Cache = z.infer<typeof cacheSchema>;

export interface EpicOptions {
  legendary: Legendary;
  installs: EpicInstalls;
  proton: Proton;
  cacheFile: string;
  /** Shows Epic's sign-in page. Resolves to a one-time code, or null if the user cancelled. */
  login: { open(): Promise<string | null>; cancel(): void };
}

function updateState(unfinished: boolean, latest: string | undefined, installed: string): Pick<Game, 'update'> {
  if (unfinished) return { update: 'unfinished' };
  return latest !== undefined && latest !== installed ? { update: 'available' } : {};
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
        .map(({ app_name: id, app_title: title, asset_infos, metadata }) => {
          const image = (type: string) => metadata.keyImages.find((i) => i.type === type)?.url;
          const attribute = (name: string) => metadata.customAttributes[name]?.value;
          const folder = attribute('CloudSaveFolder');
          const saves = folder ? { folder, include: attribute('CloudIncludeList'), exclude: attribute('CloudExcludeList') } : undefined;
          return { id, title: title.trim() || id, version: asset_infos.Windows?.build_version, tall: image('DieselGameBoxTall'), wide: image('DieselGameBox'), saves };
        })
        .filter(({ id }) => gameRefSchema.safeParse({ store: 'epic', id }).success);
      if (await legendary.isSignedIn()) await atomicWrite(cacheFile, JSON.stringify(games));
      return games;
    })().finally(() => (fetching = undefined)));
  const describe = async (games: Cache): Promise<Game[]> => {
    const [installed, partials] = await Promise.all([legendary.installed(), installs.partials()]);
    return games.map(({ id, title, tall, version, saves }) => ({
      ref: { store: 'epic', id },
      title,
      installed: id in installed,
      ...(tall && { cover: true }),
      ...(saves && { cloudSaves: 'on' as const }),
      ...(installed[id] && { sizeBytes: installed[id].install_size }),
      ...(id in partials && !(id in installed) && { partial: true }),
      ...(installed[id] && updateState(partials[id] !== undefined, version, installed[id].version)),
    }));
  };
  /** What was just installed is the newest version, even if the saved list is older. */
  const noteVersion = async (id: string) => {
    const [games, installed] = await Promise.all([readCache(), legendary.installed()]);
    const version = installed[id]?.version;
    if (games && version) await atomicWrite(cacheFile, JSON.stringify(games.map((game) => (game.id === id ? { ...game, version } : game))));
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
      await noteVersion(game.id);
    },
    update: ({ id }, ctx) =>
      proton.whileClosed('epic', id, async () => {
        await installs.update(id, ctx);
        await noteVersion(id);
      }),
    uninstall: ({ id }) => proton.whileClosed('epic', id, () => installs.uninstall(id)),
    discard: (ref) => installs.discard(ref.id),
    saves: async ({ id }) => {
      const [games, installed, account] = await Promise.all([readCache(), legendary.installed(), legendary.account()]);
      const rules = games?.find((game) => game.id === id)?.saves;
      const install = installed[id]?.install_path;
      if (!rules || !install || !account) return null;
      const places = { home: join(proton.prefix('epic', id), 'drive_c/users/steamuser'), install, account };
      const folder = () => saveFolder(rules.folder, places);
      const first = await folder();
      if (first === null) return null;
      return {
        account,
        removedWithGame: first.startsWith(join(install, '/')),
        folder: async () => (await folder()) ?? first,
        matches: saveFilter(rules),
        prepare: (signal) => proton.prepare('epic', id, signal),
        versions: (signal) => legendary.cloudSaves(id, signal),
        download: (transfer, signal) => legendary.transferSave(id, 'download', transfer, signal),
        upload: (transfer, signal) => legendary.transferSave(id, 'upload', transfer, signal),
        exclusive: (work) => proton.whileClosed('epic', id, work),
      };
    },
    launch: async ({ id }, ctx) => {
      const game = (await legendary.installed())[id];
      if (!game) throw new AppError('not-found', 'That game is not installed.');
      if (!(await stat(game.install_path).catch(() => null))) {
        throw new AppError('unavailable', "The game's files are missing. If it is on another drive, connect that first.", true);
      }
      if ((await installs.partials())[id]) throw new AppError('unavailable', 'An update for this game was not finished. Finish it in EveryLauncher first.');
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
