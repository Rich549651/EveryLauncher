import { chmod, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { AppError } from '../../errors';
import { readIfExists } from '../../runtime/fs';
import type { Runner } from '../../runtime/spawn';

const TIMEOUT = 180_000;

const gameSchema = z.object({ app_name: z.string(), app_title: z.string() });
export type LegendaryGame = z.infer<typeof gameSchema>;

/** Thin wrapper around the legendary command line, with its own config folder. */
export class Legendary {
  constructor(
    private readonly configDir: string,
    private readonly tool: () => Promise<string>,
    private readonly run: Runner,
  ) {}

  /** Local check only: legendary clears this file when Epic rejects the stored sign-in. */
  async isSignedIn(): Promise<boolean> {
    const raw = await readIfExists(join(this.configDir, 'user.json'));
    try {
      return raw !== null && z.object({ account_id: z.string().min(1) }).safeParse(JSON.parse(raw.toString('utf8'))).success;
    } catch {
      return false;
    }
  }

  async prepare(): Promise<void> {
    await this.tool();
  }

  /** legendary exits with 0 even when sign-in fails, so check what it stored. */
  async signIn(code: string): Promise<boolean> {
    await this.exec(['auth', '--code', code]);
    return this.isSignedIn();
  }

  async signOut(): Promise<void> {
    await this.exec(['auth', '--delete']);
    if (await this.isSignedIn()) throw new AppError('internal', 'Epic sign-out did not complete.', true);
  }

  async list(): Promise<LegendaryGame[]> {
    const { code, stdout } = await this.exec(['list', '--platform', 'Windows', '--json']);
    if (code !== 0) {
      if (!(await this.isSignedIn())) throw new AppError('unavailable', 'Your Epic sign-in has expired. Sign in again.');
      throw new AppError('unavailable', 'Epic Games could not be reached.', true);
    }
    try {
      return z.array(gameSchema).parse(JSON.parse(stdout));
    } catch {
      throw new AppError('internal', 'Epic Games returned a list that could not be read.', true);
    }
  }

  private async exec(args: readonly string[]) {
    // legendary writes its token file with default permissions, so keep the folder private.
    await mkdir(this.configDir, { recursive: true, mode: 0o700 });
    await chmod(this.configDir, 0o700);
    const tool = await this.tool();
    try {
      return await this.run(tool, args, {
        env: { LEGENDARY_CONFIG_PATH: this.configDir },
        signal: AbortSignal.timeout(TIMEOUT),
      });
    } catch {
      throw new AppError('unavailable', 'The Epic Games helper could not run.', true);
    }
  }
}
