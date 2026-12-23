import { join } from 'node:path';
import type { Game, ShortcutPreview, SteamAccounts } from '../../../shared/domain';
import { AppError } from '../../errors';
import type { ConfigStore } from '../../config/store';
import { readIfExists } from '../../runtime/fs';
import { chooseAccount, readAccounts } from '../accounts';
import { isSteamRunning } from '../process';
import type { Ledger } from './ledger';
import { appIdOf, EMPTY_SHORTCUTS, entriesOf, isOurs, mergeShortcuts, parseShortcuts, type ShortcutSpec } from './merge';

/** Milestone 1 only previews. Nothing in the running app writes to Steam's folders yet. */
export class SteamService {
  constructor(
    private readonly steamRoot: string,
    private readonly shimsDir: string,
    private readonly config: ConfigStore,
    private readonly ledger: Ledger,
  ) {}

  async accounts(): Promise<SteamAccounts> {
    const [accounts, config] = await Promise.all([readAccounts(this.steamRoot), this.config.read()]);
    return chooseAccount(accounts, config.steamAccountId);
  }

  async selectAccount(accountId: number): Promise<SteamAccounts> {
    const accounts = await readAccounts(this.steamRoot);
    if (!accounts.some((a) => a.accountId === accountId)) throw new AppError('not-found', 'That Steam account was not found.');
    await this.config.update({ steamAccountId: accountId });
    return chooseAccount(accounts, accountId);
  }

  async preview(installed: readonly Game[]): Promise<ShortcutPreview> {
    const { selectedId } = await this.accounts();
    if (selectedId === null) throw new AppError('unavailable', 'Choose a Steam account first.');
    const file = join(this.steamRoot, 'userdata', String(selectedId), 'config/shortcuts.vdf');
    const data = (await readIfExists(file)) ?? EMPTY_SHORTCUTS;
    const records = await this.ledger.read(selectedId);
    const owner = { ledgerIds: new Set(records.map((r) => r.appId)), shimsDir: this.shimsDir };
    const entries = entriesOf(parseShortcuts(data));
    const ourIds = new Set(entries.filter((entry) => isOurs(entry, owner)).map(appIdOf));
    const present = new Set(records.filter((r) => ourIds.has(r.appId)).map((r) => `${r.game.store}:${r.game.id}`));
    const missing = installed.filter(({ ref }) => !present.has(`${ref.store}:${ref.id}`));

    // Run the real merge in memory so the preview exercises the same safety checks.
    mergeShortcuts(data, { add: missing.map((game) => this.spec(game)) }, owner);
    return {
      accountId: selectedId,
      steamRunning: await isSteamRunning(),
      total: entries.length,
      ours: ourIds.size,
      foreign: entries.length - ourIds.size,
      wouldAdd: missing.map((game) => game.title),
    };
  }

  private spec({ ref, title }: Game): ShortcutSpec {
    return { name: title, exe: join(this.shimsDir, `${ref.store}-${ref.id}.desktop`), startDir: this.shimsDir, launchOptions: '' };
  }
}
