import { app, BrowserWindow } from 'electron';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const devUrl = app.isPackaged ? undefined : process.env['ELECTRON_RENDERER_URL'];
const pageFile = join(import.meta.dirname, '../renderer/index.html');
export const pageUrl = devUrl ?? pathToFileURL(pageFile).href;

/** With `failure`, shows only that message, for a game that was started from Steam. */
export function createWindow(failure?: string): BrowserWindow {
  const window = new BrowserWindow({
    width: 1280,
    height: 800,
    useContentSize: true,
    fullscreen: app.isPackaged,
    frame: !app.isPackaged,
    backgroundColor: '#0d1117',
    title: 'EveryLauncher',
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  window.setMenu(null);
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, allow) => allow(false));
  void window.loadURL(failure === undefined ? pageUrl : `${pageUrl}#failed=${encodeURIComponent(failure)}`);
  return window;
}
