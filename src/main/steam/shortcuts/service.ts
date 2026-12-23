import { setTimeout as sleep } from 'node:timers/promises';
import { join } from 'node:path';
import type { Game, GameRef, ShortcutPreview, SteamAccounts } from '../../../shared/domain';
import { AppError } from '../../errors';
import type { ConfigStore } from '../../config/store';
import { readIfExists } from '../../runtime/fs';
import { run, type Runner } from '../../runtime/spawn';
import { chooseAccount, readAccounts } from '../accounts';
import { isSteamRunning } from '../process';
import type { Ledger } from './ledger';
import { appIdOf, EMPTY_SHORTCUTS, entriesOf, isOurs, mergeShortcuts, parseShortcuts, shimOf } from './merge';
import { gameKey, runOptions, shimPath, writeShim } from './shim';
import { backUp, writeShortcuts } from './writer';

const HELPER = '/usr/bin/steamos-add-to-steam';

export interface SteamOptions {
  steamRoot: string;
  shims: string;
  backups: string;
  /** The AppImage that shortcuts start. Undefined when running from source. */
  launcher: string | undefined;
  helper?: string;
  running?: () => Promise<boolean>;
  exec?: Runner;
  /** How long Steam gets to save a new shortcut. */
  timeoutMs?: number;
}

export class SteamService {
  private adding = false;

  constructor(
    private readonly options: SteamOptions,
    private readonly config: ConfigStore,
    private readonly ledger: Ledger,
  ) {}

  async accounts(): Promise<SteamAccounts> {
    const [accounts, config] = await Promise.all([readAccounts(this.options.steamRoot), this.config.read()]);
    return chooseAccount(accounts, config.steamAccountId);
  }

  async selectAccount(accountId: number): Promise<SteamAccounts> {
    const accounts = await readAccounts(this.options.steamRoot);
    if (!accounts.some((a) => a.accountId === accountId)) throw new AppError('not-found', 'That Steam account was not found.');
    await this.config.update({ steamAccountId: accountId });
    return chooseAccount(accounts, accountId);
  }

  /** Marks games that have a shortcut in the selected account. Only for display, so problems are not reported here. */
  async mark(games: Game[]): Promise<Game[]> {
    try {
      const { selectedId } = await this.accounts();
      if (selectedId === null) return games;
      const shims = await this.shims(selectedId);
      return games.map((game) => (shims.has(shimPath(this.options.shims, game.ref)) ? { ...game, inSteam: true } : game));
    } catch {
      return games;
    }
  }

  /** The shortcut for this game in the selected account. */
  async find(ref: GameRef): Promise<{ accountId: number; appId: number } | null> {
    const accountId = await this.selected();
    const appId = (await this.shims(accountId)).get(shimPath(this.options.shims, ref));
    return appId === undefined ? null : { accountId, appId };
  }

  async add(game: Game): Promise<void> {
    if (this.adding) throw new AppError('conflict', 'Another game is being added to Steam.', true);
    this.adding = true;
    try {
      await this.addOnce(game);
    } finally {
      this.adding = false;
    }
  }

  async preview(installed: readonly Game[]): Promise<ShortcutPreview> {
    const accountId = await this.selected();
    const records = await this.ledger.read(accountId);
    const owner = { ledgerIds: new Set(records.map((r) => r.appId)), shimsDir: this.options.shims };
    const entries = entriesOf(parseShortcuts(await this.read(accountId)));
    const ours = entries.filter((entry) => isOurs(entry, owner)).length;
    const shims = await this.shims(accountId);
    return {
      accountId,
      steamRunning: await this.running(),
      total: entries.length,
      ours,
      foreign: entries.length - ours,
      wouldAdd: installed.filter(({ ref }) => !shims.has(shimPath(this.options.shims, ref))).map(({ title }) => title),
    };
  }

  private async addOnce({ ref, title }: Game): Promise<void> {
    const { launcher, shims, backups, steamRoot, helper = HELPER, exec = run, timeoutMs = 15_000 } = this.options;
    if (!launcher) throw new AppError('unavailable', 'Games can only be added to Steam from the EveryLauncher AppImage.');
    const accountId = await this.selected();
    const shim = shimPath(shims, ref);
    // Also finds a shortcut that Steam saved after we stopped waiting, so trying again never adds a second one.
    const existing = (await this.shims(accountId)).get(shim);
    if (existing !== undefined) return this.record(accountId, existing, ref);
    await writeShim(shims, launcher, ref, title);

    const backupDir = join(backups, String(accountId));
    if (!(await this.running())) {
      const file = this.file(accountId);
      const owner = { ledgerIds: new Set((await this.ledger.read(accountId)).map((r) => r.appId)), shimsDir: shims };
      let added: number | undefined;
      await writeShortcuts({
        file,
        backupDir,
        isSteamRunning: () => this.running(),
        mutate: (current) => {
          const spec = { name: title, exe: launcher, startDir: join(launcher, '..'), launchOptions: runOptions(ref), shortcutPath: shim };
          const result = mergeShortcuts(current, { add: [spec] }, owner);
          added = result.added[0];
          return result.data;
        },
        beforeCommit: () => this.record(accountId, added!, ref),
      });
      return;
    }

    // Steam keeps its list in memory while it runs, so ask it to add the shortcut and read back the result.
    await backUp(await this.read(accountId), backupDir);
    const others = (await readAccounts(steamRoot)).map((a) => a.accountId).filter((id) => id !== accountId);
    const before = new Set<number>();
    for (const id of others) if ((await this.shims(id).catch(() => null))?.has(shim)) before.add(id);
    const result = await exec(helper, [shim], { signal: AbortSignal.timeout(timeoutMs) }).catch(() => null);
    if (result === null || result.code !== 0) throw new AppError('unavailable', 'Steam could not be asked to add this game.', true);
    for (const end = Date.now() + timeoutMs; Date.now() < end; await sleep(250)) {
      // Steam may be halfway through writing, so a file that cannot be read yet is tried again.
      const appId = (await this.shims(accountId).catch(() => null))?.get(shim);
      if (appId !== undefined) return this.record(accountId, appId, ref);
      for (const id of others) {
        const other = before.has(id) ? undefined : (await this.shims(id).catch(() => null))?.get(shim);
        if (other === undefined) continue;
        await this.record(id, other, ref);
        throw new AppError('conflict', 'Steam added it to a different account from the one selected in Settings.');
      }
    }
    throw new AppError('unavailable', 'Steam did not confirm the new shortcut. Check your Steam library before trying again.');
  }

  /** Remembers a shortcut, and forgets older ones for the same game that were removed in Steam. */
  private async record(accountId: number, appId: number, game: GameRef): Promise<void> {
    for (const old of await this.ledger.read(accountId)) {
      if (old.appId !== appId && gameKey(old.game) === gameKey(game)) await this.ledger.forget(accountId, old.appId);
    }
    await this.ledger.record({ accountId, appId, game: { store: game.store, id: game.id } });
  }

  /** Our shims that have a shortcut, with the app id Steam uses for it. */
  private async shims(accountId: number): Promise<Map<string, number>> {
    const found = new Map<string, number>();
    for (const entry of entriesOf(parseShortcuts(await this.read(accountId)))) {
      const [shim, appId] = [shimOf(entry), appIdOf(entry)];
      if (shim && appId !== null) found.set(shim, appId);
    }
    return found;
  }

  private async selected(): Promise<number> {
    const { selectedId } = await this.accounts();
    if (selectedId === null) throw new AppError('unavailable', 'Choose a Steam account in Settings first.');
    return selectedId;
  }

  private file(accountId: number): string {
    return join(this.options.steamRoot, 'userdata', String(accountId), 'config/shortcuts.vdf');
  }

  private async read(accountId: number): Promise<Buffer> {
    return (await readIfExists(this.file(accountId))) ?? EMPTY_SHORTCUTS;
  }

  private running(): Promise<boolean> {
    return (this.options.running ?? isSteamRunning)();
  }
}
