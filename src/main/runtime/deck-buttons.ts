import { closeSync, constants, openSync, readSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

const DECK = /^HID_ID=0003:000028DE:00001205$/m;
/** The controller also has a mouse and a keyboard interface. The one with every button is Valve's own. */
const VENDOR_USAGE = Buffer.from([0x06, 0xff, 0xff]);
const REPORT_SIZE = 64;
/** The device keeps up to 64 reports and sends 250 a second. */
const POLL = 50;

/** Whether X is held, or null for a report about something else. */
export function holdsX(report: Buffer): boolean | null {
  if (report.length < 16 || report[0] !== 1 || report[2] !== 9) return null;
  return (report[8]! & 0x40) !== 0;
}

/** Calls `pressed` for each press of X on the Deck itself, whatever Steam uses the button for. Returns how to stop. */
export async function onDeckX(pressed: () => void, classes = '/sys/class/hidraw', devices = '/dev'): Promise<() => void> {
  for (const name of await readdir(classes).catch(() => [])) {
    const device = join(classes, name, 'device');
    const [info, descriptor] = await Promise.all([readFile(join(device, 'uevent'), 'utf8'), readFile(join(device, 'report_descriptor'))]).catch(() => ['', Buffer.alloc(0)] as const);
    if (!DECK.test(info) || !descriptor.subarray(0, 3).equals(VENDOR_USAGE)) continue;
    // Non-blocking, because a waiting read could never be cancelled.
    const file = openSync(join(devices, name), constants.O_RDONLY | constants.O_NONBLOCK);
    const report = Buffer.alloc(REPORT_SIZE);
    // A press that began before we were asked does not count.
    let held = true;
    const stop = () => {
      if (!timer) return;
      clearInterval(timer);
      timer = undefined;
      closeSync(file);
    };
    const read = () => {
      try {
        for (let size; timer && (size = readSync(file, report, 0, REPORT_SIZE, null)) > 0; ) {
          const now = holdsX(report.subarray(0, size));
          if (now === null) continue;
          if (now && !held) pressed();
          held = now;
        }
      } catch (error) {
        // No report is waiting. Anything else means the device has gone.
        if ((error as NodeJS.ErrnoException).code !== 'EAGAIN') stop();
      }
    };
    let timer: NodeJS.Timeout | undefined = setInterval(read, POLL);
    return stop;
  }
  return () => {};
}
