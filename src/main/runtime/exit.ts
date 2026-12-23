import { app } from 'electron';

const tasks: (() => void)[] = [];
let watching = false;

/** Runs when the app closes, however that happens. Must be synchronous. */
export function onExit(task: () => void): void {
  tasks.push(task);
  if (watching) return;
  watching = true;
  const runAll = () => tasks.splice(0).forEach((t) => t());
  app.on('before-quit', runAll);
  /*
   * Steam's "Exit game" ends all our processes at once, and Chromium's normal shutdown crashes
   * when its helpers are already gone. Stop what we started and leave at once instead. Nothing is
   * lost: files are written atomically. packaging/launch.sh deals with the other half of this.
   */
  void app.whenReady().then(() => {
    process.on('SIGTERM', () => {
      try {
        runAll();
      } finally {
        process.kill(process.pid, 'SIGKILL');
      }
    });
  });
}
