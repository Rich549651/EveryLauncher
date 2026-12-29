import { access, mkdir, rm, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { atomicWrite, isErrno } from '../runtime/fs';
import type { Runner } from '../runtime/spawn';

const NAME = 'everylauncher-cleanup.service';
/** What starts Steam in Game Mode. */
const STEAM = 'steam-launcher.service';

export interface CleanupOptions {
  /** The unpacked app and the script in it. Undefined when it runs from somewhere that will be gone later. */
  program: { exe: string; script: string } | undefined;
  /** The user's own systemd units. */
  units: string;
  run: Runner;
  systemUnits?: string;
}

/**
 * In Game Mode Steam starts before we do, and shortcuts can only be removed while it is closed. So while
 * some are waiting, SteamOS runs our cleanup just before it starts Steam. Returns whether that is arranged.
 */
export async function arrangeCleanup(needed: boolean, { program, units, run, systemUnits = '/usr/lib/systemd/user' }: CleanupOptions): Promise<boolean> {
  const unit = join(units, NAME);
  const link = join(units, `${STEAM}.wants`, NAME);
  const exists = (path: string) => access(path).then(() => true, () => false);
  const reload = () => run('systemctl', ['--user', 'daemon-reload'], { signal: AbortSignal.timeout(5_000) }).catch(() => {});
  if (!needed) {
    if (!(await exists(unit))) return false;
    await Promise.all([rm(link, { force: true }), rm(unit, { force: true })]);
    await reload();
    return false;
  }
  if (!program || !(await exists(join(systemUnits, STEAM))) || /["\\%$\p{Cc}]/u.test(program.exe + program.script)) return false;
  // Steam waits for this, but never long, and also starts when it fails.
  await atomicWrite(
    unit,
    `[Unit]
Description=Remove EveryLauncher shortcuts before Steam starts
Before=${STEAM}
ConditionPathExists=${program.exe}

[Service]
Type=oneshot
Environment=ELECTRON_RUN_AS_NODE=1
ExecStart="${program.exe}" "${program.script}"
TimeoutStartSec=15
`,
    0o644,
  );
  await mkdir(join(units, `${STEAM}.wants`), { recursive: true });
  await symlink(`../${NAME}`, link).catch((error: unknown) => {
    if (!isErrno(error, 'EEXIST')) throw error;
  });
  await reload();
  return true;
}
