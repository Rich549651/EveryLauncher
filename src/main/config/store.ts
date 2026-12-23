import { join } from 'node:path';
import { z } from 'zod';
import type { Settings } from '../../shared/domain';
import { AppError } from '../errors';
import { atomicWrite, readIfExists } from '../runtime/fs';

const configSchema = z.object({ steamAccountId: z.int().positive().nullable().default(null) });
const secretsSchema = z.object({ steamGridDbKey: z.string().default('') });
type Config = z.infer<typeof configSchema>;

/** User settings, plus secrets in a separate owner-only file. */
export class ConfigStore {
  constructor(private readonly dir: string) {}

  read(): Promise<Config> {
    return this.load('config.json', configSchema);
  }

  async update(change: Partial<Config>): Promise<void> {
    await this.save('config.json', { ...(await this.read()), ...change });
  }

  async settings(): Promise<Settings> {
    return { hasArtworkKey: (await this.artworkKey()) !== '' };
  }

  /** Stays in the main process. */
  async artworkKey(): Promise<string> {
    return (await this.load('secrets.json', secretsSchema)).steamGridDbKey;
  }

  async setArtworkKey(steamGridDbKey: string): Promise<Settings> {
    await this.save('secrets.json', { steamGridDbKey });
    return { hasArtworkKey: steamGridDbKey !== '' };
  }

  private async load<T>(name: string, schema: z.ZodType<T>): Promise<T> {
    const raw = await readIfExists(join(this.dir, name));
    try {
      return schema.parse(raw ? JSON.parse(raw.toString('utf8')) : {});
    } catch {
      // Never include the content: it may hold a secret.
      throw new AppError('bad-file', `The settings file ${name} is damaged.`);
    }
  }

  private save(name: string, value: unknown): Promise<void> {
    return atomicWrite(join(this.dir, name), JSON.stringify(value, null, 2), 0o600);
  }
}
