import { z } from 'zod';
import { AppError } from '../errors';
import { atomicWrite, readIfExists } from '../runtime/fs';

/** A small file of entries by id. Damage is reported, because what it says cannot be found out again. */
export class Records<T> {
  private readonly schema: z.ZodType<Record<string, T>>;

  constructor(
    private readonly file: string,
    entry: z.ZodType<T>,
    private readonly damaged: string,
  ) {
    this.schema = z.record(z.string(), entry);
  }

  async all(): Promise<Record<string, T>> {
    const raw = await readIfExists(this.file);
    if (!raw) return {};
    try {
      return this.schema.parse(JSON.parse(raw.toString('utf8')));
    } catch {
      throw new AppError('bad-file', this.damaged);
    }
  }

  async set(id: string, entry: T | null): Promise<void> {
    const all = await this.all();
    if (entry) all[id] = entry;
    else delete all[id];
    await atomicWrite(this.file, JSON.stringify(all));
  }
}
