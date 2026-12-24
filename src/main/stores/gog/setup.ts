import { stat } from 'node:fs/promises';
import { join, normalize } from 'node:path';
import { AppError } from '../../errors';
import type { Proton } from '../../runtime/proton';
import type { GogManifest } from './api';

export interface SetupRequest {
  id: string;
  path: string;
  /** Such as en-US. */
  language: string;
  version: string;
  manifest: GogManifest;
}

const TIMEOUT = 10 * 60_000;
/** Wine shows the whole file system as drive Z. */
const windowsPath = (path: string) => `Z:${path.replace(/\//g, '\\')}`;
const isFile = (path: string) => stat(path).then((s) => s.isFile(), () => false);

/**
 * Finishes an installation as GOG Galaxy would: copies settings into place and fills in the registry.
 * Without it DOSBox games close at once. `interpreter` provides GOG's own tool for this.
 */
export async function setUpGame(proton: Proton, interpreter: () => Promise<string>, game: SetupRequest, signal: AbortSignal): Promise<void> {
  const { id, path, language, version, manifest } = game;
  const support = join(path, 'gog-support');
  const name = new Intl.DisplayNames(['en'], { type: 'language' }).of(language.split('-')[0]!) ?? 'English';
  const options = (languageName: string) => [
    '/VERYSILENT',
    `/DIR=${windowsPath(path)}`,
    `/Language=${languageName}`,
    `/LANG=${languageName}`,
    `/lang-code=${language}`,
    `/ProductId=${id}`,
    '/galaxyclient',
    `/buildId=${version}`,
    `/versionName=${version}`,
    '/nodesktopshorctut', // spelled like this in some of GOG's own scripts
    '/nodesktopshortcut',
  ];
  const run = async (exe: string, args: string[]) => {
    const code = await proton.runTool('gog', id, exe, args, AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT)]));
    signal.throwIfAborted();
    if (code !== 0) throw new AppError('unavailable', "The game was downloaded, but GOG's setup for it did not finish. Resume to try again.", true);
  };
  if (manifest.interpreted) return run(await interpreter(), [...options(name), `/supportDir=${windowsPath(support)}`]);
  // Older games bring their own setup program.
  for (const program of manifest.setupPrograms) {
    const relative = normalize(program.replace(/\\/g, '/')).replace(/^\/+/, '');
    const exe = join(support, id, relative);
    if (!relative.startsWith('..') && (await isFile(exe))) await run(exe, options(name.toLowerCase()));
  }
}
