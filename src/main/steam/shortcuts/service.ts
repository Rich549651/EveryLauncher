import { rm } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { join } from 'node:path';
import type { Game, GameRef, RemovedShortcuts, ShortcutPreview, SteamAccounts } from '../../../shared/domain';
import { AppError } from '../../errors';
import type { ConfigStore } from '../../config/store';
import { readIfExists } from '../../runtime/fs';
import { run, type Runner } from '../../runtime/spawn';
import { chooseAccount, readAccounts } from '../accounts';
import { isSteamRunning } from '../process';
import type { Ledger, LedgerEntry } from './ledger';
import { appIdOf, EMPTY_SHORTCUTS, entriesOf, isOurs, mergeShortcuts, nameOf, parseShortcuts, shimOf, startsPlainly, type ShortcutSpec } from './merge';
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
  /** Called with whether some still have to wait for Steam to close. Returns whether restarting the device will do. */
  onWaiting?: (waiting: boolean) => Promise<boolean>;
  /** Called for each shortcut that is gone, to clean up after it. */
  onRemoved?: (accountId: number, appId: number) => Promise<void>;
}

export class SteamService {
  private busy = false;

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
      const [shims, records] = await Promise.all([this.shims(selectedId), this.ledger.read(selectedId)]);
      const removing = new Set(records.filter((record) => record.removing).map(({ appId }) => appId));
      return games.map((game) => {
        const appId = shims.get(shimPath(this.options.shims, game.ref));
        return appId === undefined ? game : { ...game, inSteam: true, ...(removing.has(appId) && { leavingSteam: true }) };
      });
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

  add(game: Game): Promise<void> {
    return this.exclusive(() => this.addOnce(game));
  }

  /** Removes the shortcut of a game, or notes that it has to go once Steam is closed. */
  remove(ref: GameRef): Promise<RemovedShortcuts> {
    return this.exclusive(async () => {
      const accountId = await this.selected();
      const appId = (await this.shims(accountId)).get(shimPath(this.options.shims, ref));
      const record = (await this.ledger.read(accountId)).find((r) => r.appId === appId);
      if (!record) throw new AppError('not-found', 'EveryLauncher did not add a shortcut for this game.');
      await this.ledger.record({ ...record, removing: true });
      return this.applyOnce();
    });
  }

  /** Removes our shortcuts for every game that is not installed. */
  removeLeftovers(installed: readonly Game[]): Promise<RemovedShortcuts> {
    return this.exclusive(async () => {
      const accountId = await this.selected();
      for (const { record } of (await this.ours(accountId)).filter(isLeftover(installed))) await this.ledger.record({ ...record, removing: true });
      return this.applyOnce();
    });
  }

  /** Changes the mind about removing one that is still waiting. */
  keep(ref: GameRef): Promise<void> {
    return this.exclusive(async () => {
      const accountId = await this.selected();
      for (const { removing, ...record } of await this.ledger.read(accountId)) {
        if (removing && gameKey(record.game) === gameKey(ref)) await this.ledger.record(record);
      }
      await this.options.onWaiting?.((await this.ledger.all()).some(({ removing }) => removing));
    });
  }

  /** Removes what is waiting, in every account. While Steam runs, it only cleans up after shortcuts that are already gone. */
  applyRemovals(): Promise<RemovedShortcuts> {
    return this.exclusive(async () => {
      await this.tidy().catch(() => {}); // tried again next time
      return this.applyOnce();
    });
  }

  /** Cleans up after shortcuts that the user removed in Steam. Records are only made for shortcuts that were seen in its list. */
  private async tidy(): Promise<void> {
    const records = (await this.ledger.all()).filter(({ removing }) => !removing);
    for (const accountId of new Set(records.map((record) => record.accountId))) {
      const raw = await readIfExists(this.file(accountId));
      if (!raw) continue; // no list at all says nothing about what the user removed
      let present: Set<number | null>;
      try {
        present = new Set(entriesOf(parseShortcuts(raw)).map(appIdOf));
      } catch {
        continue; // Steam may be halfway through writing it
      }
      for (const record of records) {
        if (record.accountId === accountId && !present.has(record.appId)) await this.cleanUp(record);
      }
    }
  }

  async preview(installed: readonly Game[]): Promise<ShortcutPreview> {
    const accountId = await this.selected();
    const total = entriesOf(parseShortcuts(await this.read(accountId))).length;
    const ours = await this.ours(accountId);
    const shims = await this.shims(accountId);
    return {
      accountId,
      steamRunning: await this.running(),
      total,
      ours: ours.length,
      foreign: total - ours.length,
      wouldAdd: installed.filter(({ ref }) => !shims.has(shimPath(this.options.shims, ref))).map(({ title }) => title),
      leftover: ours.filter(isLeftover(installed)).map(({ title }) => title),
      waiting: ours.filter(({ record }) => record.removing).map(({ title }) => title),
    };
  }

  private async exclusive<T>(work: () => Promise<T>): Promise<T> {
    if (this.busy) throw new AppError('conflict', 'Another Steam shortcut is being changed.', true);
    this.busy = true;
    try {
      return await work();
    } finally {
      this.busy = false;
    }
  }

  private async applyOnce(): Promise<RemovedShortcuts> {
    const result: RemovedShortcuts = { removed: 0, waiting: 0, restartHelps: false };
    const marked = (await this.ledger.all()).filter(({ removing }) => removing);
    for (const accountId of new Set(marked.map((record) => record.accountId))) {
      const records = marked.filter((record) => record.accountId === accountId);
      let present = await this.ours(accountId);
      const wanted = records.map(({ appId }) => appId).filter((id) => present.some(({ record }) => record.appId === id));
      if (wanted.length > 0 && !(await this.running())) {
        await writeShortcuts({
          file: this.file(accountId),
          backupDir: join(this.options.backups, String(accountId)),
          isSteamRunning: () => this.running(),
          mutate: (current) => mergeShortcuts(current, { remove: wanted }, { ledgerIds: new Set(wanted), shimsDir: this.options.shims }).data,
        });
        present = await this.ours(accountId);
        result.removed += wanted.length;
      }
      // Also cleans up after those the user removed in Steam meanwhile.
      for (const record of records) {
        if (present.some((entry) => entry.record.appId === record.appId)) result.waiting++;
        else await this.cleanUp(record);
      }
    }
    result.restartHelps = (await this.options.onWaiting?.(result.waiting > 0).catch(() => false)) ?? false;
    return result;
  }

  private async cleanUp({ accountId, appId, game }: LedgerEntry): Promise<void> {
    await this.options.onRemoved?.(accountId, appId).catch(() => {}); // only pictures
    const shim = shimPath(this.options.shims, game);
    // Every account uses the same file. When in doubt it stays.
    const accounts = await readAccounts(this.options.steamRoot).catch(() => null);
    const used = await Promise.all((accounts ?? []).map(async (account) => (await this.shims(account.accountId)).has(shim))).catch(() => [true]);
    if (accounts && !used.includes(true)) await rm(shim, { force: true });
    await this.ledger.forget(accountId, appId);
  }

  /** The shortcuts we made, with what we know about them. */
  private async ours(accountId: number): Promise<{ record: LedgerEntry; title: string }[]> {
    const records = await this.ledger.read(accountId);
    const owner = { ledgerIds: new Set(records.map((r) => r.appId)), shimsDir: this.options.shims };
    return entriesOf(parseShortcuts(await this.read(accountId)))
      .filter((entry) => isOurs(entry, owner))
      .map((entry) => {
        const record = records.find((r) => r.appId === appIdOf(entry))!;
        return { record, title: nameOf(entry) || gameKey(record.game) };
      });
  }

  /**
   * Adds EveryLauncher itself, or finds the shortcut it already has, also one that the user made. It is not
   * recorded as ours, so it is never removed along with those of games.
   */
  addLauncher(launcher: string, menuEntry: string, icon: string): Promise<{ accountId: number; appId: number; name: string; added: boolean }> {
    return this.exclusive(async () => {
      const accountId = await this.selected();
      const find = async () =>
        entriesOf(parseShortcuts(await this.read(accountId))).find((entry) => appIdOf(entry) !== null && (shimOf(entry) === menuEntry || startsPlainly(entry, launcher)));
      const present = await find();
      if (present) return { accountId, appId: appIdOf(present)!, name: nameOf(present), added: false };
      const name = 'EveryLauncher';
      const added = await this.addEntry(accountId, { name, exe: launcher, startDir: join(launcher, '..'), launchOptions: '', shortcutPath: menuEntry, icon, standalone: true }, async () => {});
      return { ...added, name, added: true };
    });
  }

  private async addOnce({ ref, title }: Game): Promise<void> {
    const { launcher, shims } = this.options;
    if (!launcher) throw new AppError('unavailable', 'Games can only be added to Steam from the EveryLauncher AppImage.');
    const accountId = await this.selected();
    const shim = shimPath(shims, ref);
    // Also finds a shortcut that Steam saved after we stopped waiting, so trying again never adds a second one.
    const existing = (await this.shims(accountId)).get(shim);
    if (existing !== undefined) return this.record(accountId, existing, ref);
    await writeShim(shims, launcher, ref, title);
    await this.addEntry(accountId, { name: title, exe: launcher, startDir: join(launcher, '..'), launchOptions: runOptions(ref), shortcutPath: shim }, (id, appId) => this.record(id, appId, ref));
  }

  /** Adds a shortcut for a `.desktop` file that exists. `record` is told where it ended up. */
  private async addEntry(
    accountId: number,
    spec: ShortcutSpec & { shortcutPath: string },
    record: (accountId: number, appId: number) => Promise<void>,
  ): Promise<{ accountId: number; appId: number }> {
    const { shims, backups, steamRoot, helper = HELPER, exec = run, timeoutMs = 15_000 } = this.options;
    const shim = spec.shortcutPath;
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
          const result = mergeShortcuts(current, { add: [spec] }, owner);
          added = result.added[0];
          return result.data;
        },
        beforeCommit: () => record(accountId, added!),
      });
      return { accountId, appId: added! };
    }

    // Steam keeps its list in memory while it runs, so ask it to add the shortcut and read back the result.
    await backUp(await this.read(accountId), backupDir);
    const others = (await readAccounts(steamRoot)).map((a) => a.accountId).filter((id) => id !== accountId);
    const before = new Set<number>();
    for (const id of others) if ((await this.shims(id).catch(() => null))?.has(shim)) before.add(id);
    const result = await exec(helper, [shim], { signal: AbortSignal.timeout(timeoutMs) }).catch(() => null);
    if (result === null || result.code !== 0) throw new AppError('unavailable', 'Steam could not be asked to add it.', true);
    for (const end = Date.now() + timeoutMs; Date.now() < end; await sleep(250)) {
      // Steam may be halfway through writing, so a file that cannot be read yet is tried again.
      const appId = (await this.shims(accountId).catch(() => null))?.get(shim);
      if (appId !== undefined) {
        await record(accountId, appId);
        return { accountId, appId };
      }
      for (const id of others) {
        const other = before.has(id) ? undefined : (await this.shims(id).catch(() => null))?.get(shim);
        if (other === undefined) continue;
        await record(id, other);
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

const isLeftover =
  (installed: readonly Game[]) =>
  ({ record }: { record: LedgerEntry }): boolean =>
    !record.removing && !installed.some(({ ref }) => gameKey(ref) === gameKey(record.game));
