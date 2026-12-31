import { createHash } from 'node:crypto';
import { chmod, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { flipFuses, FuseV1Options, FuseVersion } from '@electron/fuses';

/** Turns off ways to run other code inside the app, and puts launch.sh in front of it. See there for the reason. */
export default async function afterPack({ appOutDir, packager }) {
  const program = join(appOutDir, packager.executableName);
  // RunAsNode stays on: the cleanup before Steam starts needs it (src/main/steam/cleanup-unit.ts).
  await flipFuses(program, {
    version: FuseVersion.V1,
    [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
    [FuseV1Options.EnableNodeCliInspectArguments]: false,
    [FuseV1Options.OnlyLoadAppFromAsar]: true,
  });
  const hash = createHash('sha256');
  const script = await readFile(new URL('launch.sh', import.meta.url), 'utf8');
  for (const part of [await readFile(program), await readFile(join(appOutDir, 'resources/app.asar')), script]) hash.update(part);
  await rename(program, `${program}.bin`);
  await writeFile(program, script.replace('@BUILD_ID@', hash.digest('hex').slice(0, 16)));
  await chmod(program, 0o755);
}
