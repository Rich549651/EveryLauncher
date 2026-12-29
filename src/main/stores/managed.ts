import { rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { AddOn, Game, InstallInfo, StoreId } from '../../shared/domain';
import { gameRefSchema } from '../../shared/ipc';
import type { ArtworkUrls } from '../artwork/images';
import { AppError } from '../errors';
import { atomicWrite, readIfExists } from '../runtime/fs';
import type { Proton, ProtonLaunch } from '../runtime/proton';
import type { SaveSource } from '../saves/source';
import type { InstalledGame, StoreAdapter } from './adapter';
import { Installs, type InstallDriver } from './installs';

const cacheSchema = z.array(
  z.object({
    id: z.string(),
    title: z.string(),
    /** Newest version. Left out when unknown, which never counts as an update. */
    version: z.string().optional(),
    tall: z.string().optional(),
    wide: z.string().optional(),
    /** Where the saves are, in the store's own terms. Only present when it keeps them in its cloud. */
    saves: z.unknown().optional(),
    /** Extra content the user owns, if we can install it. */
    addOns: z.array(z.object({ id: z.string(), title: z.string(), version: z.string().optional() })).optional(),
  }),
);
type Cache = z.infer<typeof cacheSchema>;
export type ListedGame = Cache[number];

/** The user's folder in the prefix, and the game's own folder. */
export interface SavePlaces {
  home: string;
  install: string;
}

/** What differs between stores whose games we download and start ourselves. */
export interface StoreClient extends InstallDriver {
  /** Gets anything ready that signing in needs. */
  prepare(): Promise<void>;
  /** Local check only, so it works offline. */
  isSignedIn(): Promise<boolean>;
  /** False when the store does not accept the code. */
  signIn(code: string): Promise<boolean>;
  signOut(): Promise<void>;
  list(): Promise<ListedGame[]>;
  /** Parts of the list that are only known for installed games. */
  details?(id: string): Promise<Pick<ListedGame, 'version' | 'saves'>>;
  /** Looked up one by one, for stores that do not list it. */
  artwork?(id: string): Promise<ArtworkUrls>;
  installInfo(id: string): Promise<InstallInfo>;
  program(id: string, signal: AbortSignal): Promise<Omit<ProtonLaunch, 'store' | 'id'>>;
  saves(id: string, rules: unknown, places: SavePlaces): Promise<Omit<SaveSource, 'exclusive' | 'prepare'> | null>;
}

export interface ManagedOptions {
  id: StoreId;
  name: string;
  /** Folder for its games, and its name in messages. */
  short: string;
  client: StoreClient;
  proton: Proton;
  cacheFile: string;
  partialsFile: string;
  /** Shows the store's sign-in page. Resolves to a one-time code, or null if the user cancelled. */
  login: { open(): Promise<string | null>; cancel(): void };
}

const isOutdated = (latest: string | undefined, installed: string) => latest !== undefined && latest !== installed;
/** Sizes are asked for one by one, so only a few at once. */
const LOOKUPS = 3;

export function createManagedStore({ id: store, name, short, client, proton, cacheFile, partialsFile, login }: ManagedOptions): StoreAdapter {
  const installs = new Installs(client, partialsFile, short);
  let fetching: Promise<Cache> | undefined;
  const sizes = new Map<string, InstallInfo>();

  const isId = (id: string) => gameRefSchema.safeParse({ store, id }).success;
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
      const games = (await client.list()).filter(({ id }) => isId(id)).map(({ addOns, ...game }) => {
        const usable = addOns?.filter(({ id }) => isId(id));
        return { ...game, ...(usable?.length && { addOns: usable }) };
      });
      if (await client.isSignedIn()) await atomicWrite(cacheFile, JSON.stringify(games));
      return games;
    })().finally(() => (fetching = undefined)));
  const describe = async (games: Cache): Promise<Game[]> => {
    const [installed, partials] = await Promise.all([client.installed(), installs.partials()]);
    return games.map(({ id, title, tall, version, saves, addOns = [] }) => {
      const game = installed[id];
      const added = addOns.flatMap((addOn) => (installed[addOn.id] ? [{ latest: addOn.version, ...installed[addOn.id]! }] : []));
      const outdated = game && [{ latest: version, ...game }, ...added].some((part) => isOutdated(part.latest, part.version));
      const partial = partials[id];
      const update: Game['update'] = !game ? undefined : partial ? (partial.addOns ? 'add-ons' : 'unfinished') : outdated ? 'available' : undefined;
      return {
        ref: { store, id },
        title,
        installed: id in installed,
        ...((tall || client.artwork) && { cover: true }),
        ...(saves ? { cloudSaves: 'on' as const } : {}),
        ...(game && { sizeBytes: [game, ...added].reduce((sum, part) => sum + part.install_size, 0) }),
        ...(partial && !game && { partial: true }),
        ...(update && { update }),
        ...(addOns.length > 0 && { addOns: addOns.length }),
      };
    });
  };
  /** What was just installed is the newest version, even if the saved list is older. */
  const noteInstalled = async (id: string) => {
    const installed = await client.installed();
    const version = installed[id]?.version;
    if (!version) return;
    const details = await client.details?.(id).catch(() => undefined); // the next refresh finds them too
    const games = await readCache();
    if (games) await atomicWrite(cacheFile, JSON.stringify(games.map((game) => (game.id === id ? { ...game, version, ...details, ...(game.addOns && { addOns: game.addOns.map((a) => ({ ...a, version: installed[a.id]?.version ?? a.version })) }) } : game))));
  };
  const sizeOf = async (id: string, version: string | undefined): Promise<InstallInfo | undefined> => {
    const key = `${id} ${version}`;
    const known = sizes.get(key) ?? (await client.installInfo(id).catch(() => undefined));
    if (known) sizes.set(key, known);
    return known;
  };
  const listed = async (id: string) => {
    const game = (await readCache())?.find((g) => g.id === id);
    if (!game) throw new AppError('not-found', 'That game is not in your library.');
    return { ...game, addOns: game.addOns ?? [] };
  };
  /** Only add-ons the user owns for this game. */
  const chosen = (game: Awaited<ReturnType<typeof listed>>, ids: readonly string[] = []) => {
    if (!ids.every((id) => game.addOns.some((a) => a.id === id))) throw new AppError('not-found', 'That add-on is not in your library.');
    return ids;
  };
  const status = async () => ({ state: (await client.isSignedIn()) ? ('ready' as const) : ('signed-out' as const) });

  return {
    id: store,
    name,
    clientName: name,
    demo: false,
    capabilities: { ownedLibrary: true, install: 'managed', uninstall: 'managed', progress: true },
    getStatus: status,
    auth: {
      begin: async () => {
        await client.prepare();
        return { kind: 'web', instructions: `Sign in with your ${short} account below.` };
      },
      complete: async () => {
        const code = await login.open();
        if (code !== null && !(await client.signIn(code))) throw new AppError('unavailable', `${short} did not accept the sign-in. Try again.`, true);
        return status();
      },
      cancel: async () => login.cancel(),
      signOut: async () => {
        await client.signOut();
        await rm(cacheFile, { force: true });
      },
    },
    getLibrary: async ({ refresh }): Promise<Game[]> => {
      const cached = await readCache();
      let games = cached;
      if (refresh || !cached) {
        games = await fetchList().catch(async (error: unknown) => {
          // Offline: the last known list is better than none.
          if (cached && (await client.isSignedIn())) return cached;
          throw error;
        });
      }
      return describe(games ?? []);
    },
    scanInstalled: async () => (await describe((await readCache()) ?? [])).filter((game): game is InstalledGame => game.installed),
    artwork: async ({ id }) => {
      if (client.artwork) return client.artwork(id);
      const { tall, wide } = (await readCache())?.find((game) => game.id === id) ?? {};
      return { ...(tall && { tall }), ...(wide && { wide }) };
    },
    installInfo: ({ id }) => client.installInfo(id),
    install: async (ref, { directory, addOns }, ctx) => {
      const game = await listed(ref.id);
      const extra = chosen(game, addOns);
      // Even when an add-on fails, the game itself may be there.
      await proton.whileClosed(store, game.id, () => installs.install(game.id, game.title, directory, extra, ctx)).finally(() => noteInstalled(game.id));
    },
    ...(client.addOns && {
      addOns: {
        list: async ({ id }): Promise<AddOn[]> => {
          const [{ addOns }, installed] = await Promise.all([listed(id), client.installed()]);
          const result: AddOn[] = [];
          const add = async ({ id: addOn, title, version }: (typeof addOns)[number], i: number) => {
            const there = installed[addOn];
            const size = there ? { installBytes: there.install_size } : await sizeOf(addOn, version);
            result[i] = { id: addOn, title, installed: there !== undefined, ...size };
          };
          // The first one alone, so that at most one lookup renews the sign-in.
          for (let i = 0; i < addOns.length; i += i === 0 ? 1 : LOOKUPS) {
            await Promise.all(addOns.slice(i, i === 0 ? 1 : i + LOOKUPS).map((addOn, n) => add(addOn, i + n)));
          }
          return result;
        },
        install: async ({ id }, addOns, ctx) => {
          const ids = chosen(await listed(id), addOns);
          await proton.whileClosed(store, id, () => installs.installAddOns(id, ids, ctx)).finally(() => noteInstalled(id));
        },
        uninstall: async ({ id }, addOn) => {
          chosen(await listed(id), [addOn]);
          await proton.whileClosed(store, id, () => installs.uninstallAddOn(id, addOn));
        },
      },
    }),
    update: ({ id }, ctx) =>
      proton.whileClosed(store, id, async () => {
        const [games, installed] = await Promise.all([readCache(), client.installed()]);
        const addOns = games?.find((game) => game.id === id)?.addOns ?? [];
        const added = addOns.flatMap((a) => (installed[a.id] ? [{ id: a.id, outdated: isOutdated(a.version, installed[a.id]!.version) }] : []));
        await installs.update(id, added, ctx);
        await noteInstalled(id);
      }),
    uninstall: ({ id }) => proton.whileClosed(store, id, () => installs.uninstall(id)),
    discard: ({ id }) => proton.whileClosed(store, id, () => installs.discard(id)),
    saves: async ({ id }) => {
      const [games, installed] = await Promise.all([readCache(), client.installed()]);
      const rules = games?.find((game) => game.id === id)?.saves;
      const install = installed[id]?.install_path;
      if (!rules || !install) return null;
      const source = await client.saves(id, rules, { home: join(proton.prefix(store, id), 'drive_c/users/steamuser'), install });
      return (
        source && {
          ...source,
          prepare: (signal) => proton.prepare(store, id, signal),
          exclusive: (work) => proton.whileClosed(store, id, work),
        }
      );
    },
    launch: async ({ id }, ctx) => {
      const game = (await client.installed())[id];
      if (!game) throw new AppError('not-found', 'That game is not installed.');
      if (!(await stat(game.install_path).catch(() => null))) {
        throw new AppError('unavailable', "The game's files are missing. If it is on another drive, connect that first.", true);
      }
      const partial = (await installs.partials())[id];
      if (partial) throw new AppError('unavailable', `An ${partial.addOns ? 'add-on' : 'update'} for this game was not finished. Finish it in EveryLauncher first.`);
      return { exitCode: await proton.launch({ store, id, ...(await client.program(id, ctx.signal)) }, ctx) };
    },
  };
}
