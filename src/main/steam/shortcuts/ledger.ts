import { z } from 'zod';
import { gameRefSchema } from '../../../shared/ipc';
import { AppError } from '../../errors';
import { atomicWrite, readIfExists } from '../../runtime/fs';

const schema = z.strictObject({
  version: z.literal(1),
  shortcuts: z.array(
    z.strictObject({
      accountId: z.int().positive(),
      appId: z.int().positive().max(0xffffffff),
      game: gameRefSchema,
      /** To be removed as soon as Steam is closed. */
      removing: z.literal(true).optional(),
    }),
  ),
});
export type LedgerEntry = z.infer<typeof schema>['shortcuts'][number];

/** Remembers which Steam shortcuts we created. */
export class Ledger {
  constructor(private readonly file: string) {}

  async read(accountId: number): Promise<LedgerEntry[]> {
    return (await this.load()).filter((entry) => entry.accountId === accountId);
  }

  async all(): Promise<LedgerEntry[]> {
    return this.load();
  }

  async record(entry: LedgerEntry): Promise<void> {
    const others = (await this.load()).filter((e) => e.accountId !== entry.accountId || e.appId !== entry.appId);
    await this.save([...others, entry]);
  }

  async forget(accountId: number, appId: number): Promise<void> {
    await this.save((await this.load()).filter((e) => e.accountId !== accountId || e.appId !== appId));
  }

  /** A damaged ledger is an error, not an empty one: resetting it would orphan our shortcuts. */
  private async load(): Promise<LedgerEntry[]> {
    const raw = await readIfExists(this.file);
    if (!raw) return [];
    try {
      return schema.parse(JSON.parse(raw.toString('utf8'))).shortcuts;
    } catch {
      throw new AppError('bad-file', "EveryLauncher's shortcut records are damaged.");
    }
  }

  private save(shortcuts: LedgerEntry[]): Promise<void> {
    return atomicWrite(this.file, JSON.stringify({ version: 1, shortcuts }, null, 2));
  }
}
