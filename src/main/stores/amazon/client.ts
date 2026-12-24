import { chmod, mkdir, rm, rmdir, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { z } from 'zod';
import type { InstallInfo } from '../../../shared/domain';
import { AppError } from '../../errors';
import { atomicWrite, readIfExists } from '../../runtime/fs';
import type { Proton, ProtonLaunch } from '../../runtime/proton';
import type { JobContext } from '../adapter';
import type { ListedGame, StoreClient } from '../managed';
import { gameProgram, insideGame } from '../program';
import { Records } from '../records';
import { expired, newAttempt, sessionSchema, signInUrl, type AmazonApi, type AmazonSession, type Entitlement } from './api';
import { downloadFiles } from './download';
import { readFuel } from './fuel';
import { layOut } from './manifest';

const SETUP_TIMEOUT = 5 * 60_000;
/** Get a new token a little before the old one stops working. */
const MARGIN = 5 * 60_000;

const installedSchema = z.object({
  install_path: z.string().min(1),
  install_size: z.number(),
  version: z.string(),
  entitlement: z.string(),
  sku: z.string(),
});
type Installed = z.infer<typeof installedSchema>;
/** What each file should contain, by path. Empty while that is uncertain, during a download. */
const contentSchema = z.record(z.string(), z.string());
type Content = z.infer<typeof contentSchema>;

const windowsPath = (path: string) => `Z:${path.replace(/\//g, '\\')}`;

/** Amazon Games, without its app: signs in, downloads and remembers what is installed. */
export class AmazonClient implements StoreClient {
  private attempt = newAttempt();
  private owned: Entitlement[] | undefined;
  private refreshing: Promise<AmazonSession> | undefined;
  private readonly records: Records<Installed>;

  constructor(
    /** Private folder, for the sign-in and lists of files. */
    private readonly dir: string,
    installedFile: string,
    private readonly api: AmazonApi,
    private readonly proton: Proton,
  ) {
    this.records = new Records(installedFile, installedSchema, 'The list of installed Amazon games could not be read.');
  }

  /** The page to sign in on. It belongs to the next `signIn`. */
  get signInUrl(): string {
    return signInUrl(this.attempt);
  }

  async prepare(): Promise<void> {}

  async isSignedIn(): Promise<boolean> {
    return (await this.stored()) !== null;
  }

  async signIn(code: string): Promise<boolean> {
    const attempt = this.attempt;
    this.attempt = newAttempt(); // each works once
    const session = await this.api.register(code, attempt);
    if (session) await this.store(session);
    return session !== null;
  }

  async signOut(): Promise<void> {
    // Also when offline: the device then stays listed in the Amazon account, but nothing here can use it.
    await this.session().then((session) => this.api.deregister(session)).catch(() => {});
    await rm(this.sessionFile, { force: true });
    this.owned = undefined;
  }

  async list(): Promise<ListedGame[]> {
    const session = await this.session();
    this.owned = await this.api.library(session);
    const installed = Object.keys(await this.installed());
    const versions = await this.api.versions(session, installed);
    return this.owned.map(({ id, title, tall, wide }) => ({
      id,
      title,
      ...(tall && { tall }),
      ...(wide && { wide }),
      ...(versions[id] && { version: versions[id] }),
    }));
  }

  installed(): Promise<Record<string, Installed>> {
    return this.records.all();
  }

  async installInfo(id: string): Promise<InstallInfo> {
    const { entitlement } = await this.entitlement(id);
    const files = await this.api.files(await this.api.download(await this.session(), entitlement));
    const bytes = files.reduce((sum, { size }) => sum + size, 0);
    return { downloadBytes: bytes, installBytes: bytes }; // Amazon does not compress them
  }

  async install(id: string, parent: string, folder: string, ctx: JobContext): Promise<void> {
    const { entitlement, sku } = await this.entitlement(id);
    const path = join(parent, folder);
    if (!(await stat(path).catch(() => null))) await this.forgetDownload(id);
    await this.bringUpToDate(id, { install_path: path, entitlement, sku }, ctx);
  }

  async update(id: string, _state: unknown, ctx: JobContext): Promise<void> {
    await this.bringUpToDate(id, (await this.installed())[id]!, ctx);
  }

  async uninstall(id: string): Promise<void> {
    const path = (await this.installed())[id]?.install_path;
    if (!path || basename(dirname(path)) !== 'Amazon') throw new AppError('conflict', 'That folder was not created by EveryLauncher, so it was left alone.');
    await rm(path, { recursive: true, force: true });
    await this.forgetDownload(id);
    await this.records.set(id, null);
  }

  async forgetDownload(id: string): Promise<void> {
    await rm(this.contentFile(id), { force: true });
  }

  async program(id: string): Promise<Omit<ProtonLaunch, 'store' | 'id'>> {
    const { install_path: path, entitlement, sku } = (await this.installed())[id]!;
    const { Main } = await readFuel(path);
    const libraries = join(this.librariesDir, 'Amazon Games Services');
    return {
      ...(await gameProgram(path, Main.Command, Main.Args, Main.WorkingSubdirOverride ?? '')),
      env: {
        FUEL_DIR: windowsPath(join(libraries, 'Legacy')),
        AMAZON_GAMES_SDK_PATH: windowsPath(join(libraries, 'AmazonGamesSDK')),
        AMAZON_GAMES_FUEL_ENTITLEMENT_ID: entitlement,
        AMAZON_GAMES_FUEL_PRODUCT_SKU: sku,
        AMAZON_GAMES_FUEL_DISPLAY_NAME: (await this.stored())?.name ?? '',
      },
    };
  }

  /** Amazon Games does not keep saves in its cloud. */
  async saves(): Promise<null> {
    return null;
  }

  /** Installs, updates or resumes: only what differs from the newest version is downloaded. */
  private async bringUpToDate(id: string, game: Omit<Installed, 'version' | 'install_size'>, ctx: JobContext): Promise<void> {
    const { install_path: root, entitlement, sku } = game;
    const again = async () => this.api.download(await this.session(), entitlement);
    const download = await again();
    const before = await this.readContent(id);
    const files = layOut(await this.api.files(download), Object.keys(before));
    await mkdir(root, { recursive: true });

    // Files that this version did not change are left alone, because games also keep settings in them.
    const wanted = [];
    for (const file of files) {
      if (before[file.path] !== file.hash || !(await stat(join(root, file.path)).catch(() => null))) wanted.push(file);
    }
    const after: Content = Object.fromEntries(files.map(({ path, hash }) => [path, hash]));
    const removed = Object.keys(before).filter((path) => !(path in after));
    const uncertain = Object.fromEntries([...wanted.map(({ path }) => path), ...removed].map((path) => [path, '']));
    await this.writeContent(id, { ...before, ...uncertain });
    await downloadFiles(root, wanted, this.api.source(download, again), ctx);
    for (const path of removed) await this.remove(root, path);

    ctx.stage?.('Setting up the game');
    await this.fetchLibraries(ctx);
    await this.setUp(id, root, ctx);
    ctx.stage?.(undefined);
    await this.writeContent(id, after);
    await this.records.set(id, { install_path: root, install_size: files.reduce((sum, { size }) => sum + size, 0), version: download.versionId, entitlement, sku });
  }

  private async remove(root: string, path: string): Promise<void> {
    await rm(join(root, path), { force: true });
    try {
      for (let dir = dirname(path); dir !== '.'; dir = dirname(dir)) await rmdir(join(root, dir));
    } catch {
      // not empty
    }
  }

  /** Installs what the game needs, such as Visual C++. */
  private async setUp(id: string, root: string, ctx: JobContext): Promise<void> {
    for (const { Command, Args } of (await readFuel(root)).PostInstall) {
      const exe = await insideGame(root, Command);
      if (!(await stat(exe).catch(() => null))?.isFile()) continue;
      const code = await this.proton.runTool('amazon', id, exe, Args, AbortSignal.any([ctx.signal, AbortSignal.timeout(SETUP_TIMEOUT)]));
      ctx.signal.throwIfAborted();
      // Not a reason to stop: these also "fail" when Proton already has the same or something newer.
      if (code !== 0) ctx.log(`${basename(exe)} ended with code ${code}`);
    }
  }

  /** Libraries from the Amazon Games app that some games look for. */
  private async fetchLibraries(ctx: JobContext): Promise<void> {
    const marker = join(this.librariesDir, 'version');
    if (await readIfExists(marker)) return;
    const download = await this.api.appDownload();
    const files = layOut(await this.api.files(download)).filter(({ path }) => /FuelSDK_x64\.dll$|AmazonGamesSDK_[^/]*$/.test(path));
    await mkdir(this.librariesDir, { recursive: true });
    const source = this.api.source(download, () => this.api.appDownload());
    await downloadFiles(this.librariesDir, files, source, { ...ctx, progress: () => {} });
    await atomicWrite(marker, download.versionId);
  }

  private async entitlement(id: string): Promise<Entitlement> {
    this.owned ??= await this.api.library(await this.session());
    const game = this.owned.find((owned) => owned.id === id);
    if (!game) throw new AppError('not-found', 'That game is not in your Amazon library.');
    return game;
  }

  private async session(): Promise<AmazonSession> {
    const session = await this.stored();
    if (!session) throw new AppError('unavailable', 'Sign in to Amazon Games first.');
    if (Date.now() < session.expires - MARGIN) return session;
    return (this.refreshing ??= (async () => {
      const fresh = await this.api.refresh(session);
      if (!fresh) throw expired();
      await this.store(fresh);
      return fresh;
    })().finally(() => (this.refreshing = undefined)));
  }

  private async stored(): Promise<AmazonSession | null> {
    const raw = await readIfExists(this.sessionFile);
    try {
      return raw && sessionSchema.parse(JSON.parse(raw.toString('utf8')));
    } catch {
      return null;
    }
  }

  private async store(session: AmazonSession): Promise<void> {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    await chmod(this.dir, 0o700);
    await atomicWrite(this.sessionFile, JSON.stringify(session));
  }

  private async readContent(id: string): Promise<Content> {
    try {
      return contentSchema.parse(JSON.parse((await readIfExists(this.contentFile(id)))?.toString('utf8') ?? '{}'));
    } catch {
      return {}; // then every file is checked
    }
  }

  private writeContent(id: string, content: Content): Promise<void> {
    return atomicWrite(this.contentFile(id), JSON.stringify(content));
  }

  private get sessionFile(): string {
    return join(this.dir, 'auth.json');
  }

  private get librariesDir(): string {
    return join(this.dir, 'libraries');
  }

  private contentFile(id: string): string {
    return join(this.dir, 'files', `${id}.json`);
  }
}
