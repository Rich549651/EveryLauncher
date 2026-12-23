import type { EveryLauncherApi } from '../../shared/ipc';

declare global {
  interface Window {
    everylauncher: EveryLauncherApi;
  }
}
