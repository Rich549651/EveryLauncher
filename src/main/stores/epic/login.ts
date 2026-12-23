import { session, WebContentsView, type BrowserWindow, type Rectangle, type WebContents } from 'electron';
import { AppError } from '../../errors';

const CLIENT_ID = '34a02cf8f4414e29b15921876da36f9a'; // Epic's public launcher client, as used by legendary
const REDIRECT = `https://www.epicgames.com/id/api/redirect?clientId=${CLIENT_ID}&responseType=code`;
const LOGIN = `https://www.epicgames.com/id/login?redirectUrl=${encodeURIComponent(REDIRECT)}`;

/** Space the app keeps for its own title row and hint bar. Matches SignIn.svelte. */
const TOP = 96;
const BOTTOM = 64;

export interface LoginUrls {
  start: string;
  finish: string;
}

/**
 * Shows Epic's own sign-in page inside our window. The page gets no preload, no Node and a
 * throwaway session, and we read nothing from it except the final one-time code.
 */
export class EpicLogin {
  private active: { finish: (code: string | null) => void } | undefined;

  constructor(
    private readonly window: () => BrowserWindow | null,
    private readonly urls: LoginUrls = { start: LOGIN, finish: REDIRECT },
  ) {}

  cancel(): void {
    this.active?.finish(null);
  }

  open(): Promise<string | null> {
    const window = this.window();
    if (!window || this.active) return Promise.reject(new AppError('conflict', 'A sign-in is already open.'));

    const store = session.fromPartition('epic-login'); // no "persist:" prefix, so it stays in memory
    store.setPermissionRequestHandler((_contents, _permission, allow) => allow(false));
    store.on('will-download', (event) => event.preventDefault());
    const webPreferences = { session: store, sandbox: true, contextIsolation: true, nodeIntegration: false };
    const view = new WebContentsView({ webPreferences });
    const { webContents } = view;
    webContents.setUserAgent(webContents.getUserAgent().replace(/ (EveryLauncher|everylauncher|Electron)\/\S+/g, ''));

    const place = () => {
      const [width = 0, height = 0] = window.getContentSize();
      const bounds: Rectangle = { x: 0, y: TOP, width, height: Math.max(0, height - TOP - BOTTOM) };
      view.setBounds(bounds);
    };
    const guard = (contents: WebContents) => {
      const secureOnly = (event: { preventDefault(): void }, url: string) => {
        if (new URL(url).origin !== new URL(this.urls.start).origin && !url.startsWith('https://')) event.preventDefault();
      };
      contents.on('will-navigate', (event) => secureOnly(event, event.url));
      contents.on('will-redirect', (event) => secureOnly(event, event.url));
      contents.on('before-input-event', (event, input) => {
        if (input.type !== 'keyDown' || input.key !== 'Escape') return;
        event.preventDefault();
        this.cancel();
      });
    };
    guard(webContents);
    // "Sign in with ..." buttons may open a window of their own.
    webContents.setWindowOpenHandler(({ url }) =>
      url.startsWith('https://') ? { action: 'allow', overrideBrowserWindowOptions: { parent: window, webPreferences } } : { action: 'deny' },
    );
    webContents.on('did-create-window', (popup) => {
      popup.setMenu(null);
      popup.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      guard(popup.webContents);
    });

    return new Promise<string | null>((resolve, reject) => {
      let settled = false;
      const settle = (done: () => void) => {
        if (settled) return;
        settled = true;
        this.active = undefined;
        window.off('resize', place);
        window.off('closed', onClosed);
        if (!window.isDestroyed()) {
          window.contentView.removeChildView(view);
          window.webContents.focus();
        }
        if (!webContents.isDestroyed()) webContents.close();
        void store.clearStorageData();
        done();
      };
      const onClosed = () => settle(() => resolve(null));
      this.active = { finish: (code) => settle(() => resolve(code)) };

      const finishUrl = new URL(this.urls.finish);
      webContents.on('did-finish-load', () => {
        const url = new URL(webContents.getURL());
        if (url.origin !== finishUrl.origin || url.pathname !== finishUrl.pathname) return;
        void webContents.executeJavaScript('document.body.innerText').then(
          (text: unknown) => {
            const code = readCode(String(text));
            if (code) this.active?.finish(code);
            else settle(() => reject(new AppError('unavailable', 'Epic did not return a sign-in code. Try again.', true)));
          },
          () => settle(() => reject(new AppError('unavailable', 'The Epic sign-in page could not be read.', true))),
        );
      });
      webContents.on('did-fail-load', (_event, code, _text, _url, isMainFrame) => {
        // -3 is an aborted load, which happens during normal redirects.
        if (isMainFrame && code !== -3) settle(() => reject(new AppError('unavailable', 'The Epic sign-in page could not be opened.', true)));
      });

      window.contentView.addChildView(view);
      window.on('resize', place);
      window.on('closed', onClosed);
      place();
      webContents.focus();
      webContents.loadURL(this.urls.start).catch(() => {}); // reported by did-fail-load
    });
  }
}

export function readCode(text: string): string | null {
  try {
    const { authorizationCode } = JSON.parse(text) as { authorizationCode?: unknown };
    return typeof authorizationCode === 'string' && /^[A-Za-z0-9]{16,128}$/.test(authorizationCode) ? authorizationCode : null;
  } catch {
    return null;
  }
}
