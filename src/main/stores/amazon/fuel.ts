import { join } from 'node:path';
import JSON5 from 'json5';
import { z } from 'zod';
import { readIfExists } from '../../runtime/fs';
import { notStartable } from '../program';

const args = z.array(z.string()).nullish().transform((list) => list ?? []);
const fuelSchema = z.object({
  Main: z.object({ Command: z.string().min(1), Args: args, WorkingSubdirOverride: z.string().nullish() }),
  PostInstall: z.array(z.object({ Command: z.string().min(1), Args: args })).nullish().catch([]).transform((list) => list ?? []),
});
export type Fuel = z.infer<typeof fuelSchema>;

/** The file in each game that says how to set it up and start it. People write it by hand, with comments. */
export async function readFuel(install: string): Promise<Fuel> {
  try {
    return fuelSchema.parse(JSON5.parse((await readIfExists(join(install, 'fuel.json')))!.toString('utf8').replace(/^\uFEFF/, '')));
  } catch {
    throw notStartable();
  }
}
