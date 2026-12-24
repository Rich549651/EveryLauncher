import { join } from 'node:path';
import type { StoreAdapter } from '../adapter';
import { createManagedStore, type ManagedOptions, type StoreClient } from '../managed';
import type { Legendary } from './legendary';
import { saveFilter, saveFolder, saveRulesSchema, stampNewest } from './saves';

function epicClient(legendary: Legendary): StoreClient {
  return {
    prepare: () => legendary.prepare(),
    isSignedIn: () => legendary.isSignedIn(),
    signIn: (code) => legendary.signIn(code),
    signOut: () => legendary.signOut(),
    installed: () => legendary.installed(),
    install: (id, parent, folder, ctx) => legendary.install(id, parent, folder, ctx),
    // A different version is on record although we never saw the update finish: its downloader crashed.
    update: (id, { changed }, ctx) => legendary.update(id, changed, ctx),
    uninstall: (id) => legendary.uninstall(id),
    forgetDownload: (id) => legendary.forgetDownload(id),
    installInfo: (id) => legendary.installInfo(id),
    list: async () =>
      (await legendary.list()).map(({ app_name: id, app_title: title, asset_infos, metadata }) => {
        const image = (type: string) => metadata.keyImages.find((i) => i.type === type)?.url;
        const attribute = (name: string) => metadata.customAttributes[name]?.value;
        const folder = attribute('CloudSaveFolder');
        const saves = folder ? { folder, include: attribute('CloudIncludeList'), exclude: attribute('CloudExcludeList') } : undefined;
        return { id, title: title.trim() || id, version: asset_infos.Windows?.build_version, tall: image('DieselGameBoxTall'), wide: image('DieselGameBox'), saves };
      }),
    program: async (id, signal) => {
      const details = await legendary.launchDetails(id, signal);
      return {
        exe: join(details.game_directory, details.game_executable),
        args: [...details.game_parameters, ...details.user_parameters, ...details.egl_parameters],
        cwd: details.working_directory,
        installPath: details.game_directory,
        env: details.environment,
      };
    },
    saves: async (id, saved, places) => {
      const rules = saveRulesSchema.safeParse(saved).data;
      const account = await legendary.account();
      if (!rules || !account) return null;
      const folder = () => saveFolder(rules.folder, { ...places, account });
      const first = await folder();
      if (first === null) return null;
      return {
        account,
        removedWithGame: first.startsWith(join(places.install, '/')),
        folders: async () => ({ '': (await folder()) ?? first }),
        matches: saveFilter(rules),
        versions: (signal) => legendary.cloudSaves(id, signal),
        download: (transfer, signal) => legendary.transferSave(id, 'download', transfer, signal),
        upload: async (transfer, versions, signal) => {
          const added = await stampNewest(transfer, versions);
          await legendary.transferSave(id, 'upload', transfer, signal);
          return [...versions, added];
        },
      };
    },
  };
}

export const createEpicStore = ({ legendary, ...options }: Pick<ManagedOptions, 'proton' | 'cacheFile' | 'partialsFile' | 'login'> & { legendary: Legendary }): StoreAdapter =>
  createManagedStore({ id: 'epic', name: 'Epic Games', short: 'Epic', client: epicClient(legendary), ...options });
