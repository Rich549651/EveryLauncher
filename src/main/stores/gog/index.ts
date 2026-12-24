import { join } from 'node:path';
import { z } from 'zod';
import type { ArtworkUrls } from '../../artwork/images';
import { atomicWrite, readIfExists } from '../../runtime/fs';
import type { Folders } from '../../saves/files';
import type { StoreAdapter } from '../adapter';
import { createManagedStore, type ManagedOptions, type SavePlaces, type StoreClient } from '../managed';
import { findFolder, windowsFolders } from '../saves';
import { saveRulesSchema, type GogApi, type GogToken, type SaveRules } from './api';
import type { Gogdl } from './gogdl';
import { readProgram } from './program';

const artworkSchema = z.record(z.string(), z.object({ tall: z.string().optional(), wide: z.string().optional() }));

/** Saves artwork addresses, so that covers also show offline. */
function artworkCache(file: string, find: (id: string) => Promise<ArtworkUrls>) {
  let known: Promise<Record<string, ArtworkUrls>> | undefined;
  let saving: Promise<void> | undefined;
  const load = async () => {
    try {
      return artworkSchema.parse(JSON.parse((await readIfExists(file))?.toString('utf8') ?? '{}'));
    } catch {
      return {}; // only a cache
    }
  };
  return async (id: string): Promise<ArtworkUrls> => {
    const all = await (known ??= load());
    if (!all[id]) {
      all[id] = await find(id);
      // Many covers load at once: write them together.
      saving ??= new Promise((resolve) => setTimeout(resolve, 200)).then(() => {
        saving = undefined;
        return atomicWrite(file, JSON.stringify(all)).catch(() => {});
      });
    }
    return all[id];
  };
}

export async function gogFolders({ locations }: Pick<SaveRules, 'locations'>, places: SavePlaces): Promise<Folders> {
  const { local, localLow, roaming, documents, savedGames } = windowsFolders(places.home);
  const values = {
    install: places.install,
    application_data_local: local,
    application_data_local_low: localLow,
    application_data_roaming: roaming,
    documents,
    saved_games: savedGames,
  };
  const folders: Folders = {};
  for (const { name, location } of locations) {
    const folder = await findFolder(location, /<\?(\w+)\?>/g, values, places);
    if (folder) folders[name] = folder;
  }
  return folders;
}

function gogClient(gogdl: Gogdl, api: GogApi, artworkFile: string): StoreClient {
  const details = async (id: string) => {
    const build = await api.latestBuild(id);
    const { identity } = await api.manifest(id, build);
    return { version: build.build_id, saves: identity ? await api.saveRules(identity.clientId) : undefined };
  };
  return {
    prepare: () => gogdl.prepare(),
    isSignedIn: async () => (await gogdl.account()) !== null,
    signIn: (code) => gogdl.signIn(code),
    signOut: () => gogdl.signOut(),
    installed: () => gogdl.installed(),
    install: (id, parent, folder, ctx) => gogdl.install(id, parent, folder, ctx),
    update: (id, state, ctx) => gogdl.update(id, state, ctx),
    uninstall: (id) => gogdl.uninstall(id),
    forgetDownload: (id) => gogdl.forgetDownload(id),
    installInfo: (id) => gogdl.installInfo(id),
    details,
    artwork: artworkCache(artworkFile, (id) => api.artwork(id)),
    list: async () => {
      const [games, installed] = await Promise.all([gogdl.token().then((token) => api.games(token)), gogdl.installed()]);
      // Asking about every owned game would take one request each.
      return Promise.all(games.map(async (game) => (game.id in installed ? { ...game, ...(await details(game.id)) } : game)));
    },
    program: async (id) => readProgram(id, (await gogdl.installed())[id]!.install_path),
    saves: async (id, saved, places) => {
      const rules = saveRulesSchema.safeParse(saved).data;
      const account = await gogdl.account();
      if (!rules || !account) return null;
      const folders = () => gogFolders(rules, places);
      const first = await folders();
      if (Object.keys(first).length === 0) return null;
      // Only what we have a folder for may be changed in the cloud.
      const usable = { ...rules, locations: rules.locations.filter(({ name }) => name in first) };
      let token: Promise<GogToken> | undefined;
      const authorize = () =>
        (token ??= (async () => {
          const { identity } = await api.manifest(id, await api.latestBuild(id));
          return gogdl.token(identity ?? undefined);
        })().catch((error: unknown) => {
          token = undefined;
          throw error;
        }));
      const versions = async (signal: AbortSignal) => (await api.stored(await authorize(), usable, signal)).map(({ name, hash }) => `${hash}:${name}`);
      return {
        account,
        removedWithGame: Object.values(first).some((folder) => folder.startsWith(join(places.install, '/'))),
        folders,
        matches: () => true,
        versions,
        download: async (transfer, signal) => api.downloadSaves(await authorize(), usable, transfer, signal),
        upload: async (transfer, _versions, signal) => {
          await api.uploadSaves(await authorize(), usable, transfer, signal);
          return versions(signal);
        },
      };
    },
  };
}

export interface GogOptions extends Pick<ManagedOptions, 'proton' | 'cacheFile' | 'partialsFile' | 'login'> {
  gogdl: Gogdl;
  api: GogApi;
  artworkFile: string;
}

export const createGogStore = ({ gogdl, api, artworkFile, ...options }: GogOptions): StoreAdapter =>
  createManagedStore({ id: 'gog', name: 'GOG', short: 'GOG', client: gogClient(gogdl, api, artworkFile), ...options });
