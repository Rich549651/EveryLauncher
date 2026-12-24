import { session, WebContentsView, type BrowserWindow, type Rectangle, type WebContents } from 'electron';
import { AppError } from '../errors';

/** Space the app keeps for its own title row and hint bar. Matches SignIn.svelte. */
const TOP = 96;
const BOTTOM = 64;

export interface LoginPage {
  /** The store's name in messages. */
  name: string;
  start: string;
  /** Page the store ends on. */
  finish: string;
  /** Leaves our name out of the browser description. Never for a page with Cloudflare's check, which fails when that does not match. */
  hideName?: boolean;
  /** Finds the one-time code in the final page's address or text. */
  read(url: URL, text: string): string | null;
}
type Urls = Pick<LoginPage, 'start' | 'finish'>;

const EPIC_CLIENT = '34a02cf8f4414e29b15921876da36f9a'; // Epic's public launcher client, as used by legendary
const EPIC_FINISH = `https://www.epicgames.com/id/api/redirect?clientId=${EPIC_CLIENT}&responseType=code`;
export const EPIC_LOGIN: LoginPage = {
  name: 'Epic',
  start: `https://www.epicgames.com/id/login?redirectUrl=${encodeURIComponent(EPIC_FINISH)}`,
  finish: EPIC_FINISH,
  hideName: true,
  read: (_url, text) => readCode(text),
};

const GOG_CLIENT = '46899977096215655'; // GOG Galaxy's public client, as used by gogdl
const GOG_FINISH = 'https://embed.gog.com/on_login_success?origin=client';
export const GOG_LOGIN: LoginPage = {
  name: 'GOG',
  start: `https://auth.gog.com/auth?client_id=${GOG_CLIENT}&redirect_uri=${encodeURIComponent(GOG_FINISH)}&response_type=code&layout=client2`,
  finish: GOG_FINISH,
  read: (url) => /^[\w-]{16,512}$/.exec(url.searchParams.get('code') ?? '')?.[0] ?? null,
};

/** The page to start on differs each time, so it is filled in later. */
export const AMAZON_LOGIN: Omit<LoginPage, 'start'> = {
  name: 'Amazon',
  finish: 'https://www.amazon.com/',
  read: (url) => /^[^\s&#]{8,1024}$/.exec(url.searchParams.get('openid.oa2.authorization_code') ?? '')?.[0] ?? null,
};

/**
 * Shows a store's own sign-in page inside our window. The page gets no preload, no Node and a
 * throwaway session, and we read nothing from it except the final one-time code.
 */
export class WebLogin {
  private active: { finish: (code: string | null) => void } | undefined;

  constructor(
    private readonly window: () => BrowserWindow | null,
    private readonly page: LoginPage,
    private readonly urls: Urls = page,
  ) {}

  cancel(): void {
    this.active?.finish(null);
  }

  open(): Promise<string | null> {
    const window = this.window();
    if (!window || this.active) return Promise.reject(new AppError('conflict', 'A sign-in is already open.'));

    const store = session.fromPartition(`${this.page.name}-login`); // no "persist:" prefix, so it stays in memory
    store.setPermissionRequestHandler((_contents, _permission, allow) => allow(false));
    store.on('will-download', (event) => event.preventDefault());
    const webPreferences = { session: store, sandbox: true, contextIsolation: true, nodeIntegration: false };
    const view = new WebContentsView({ webPreferences });
    const { webContents } = view;
    if (this.page.hideName) webContents.setUserAgent(webContents.getUserAgent().replace(/ (EveryLauncher|everylauncher|Electron)\/\S+/g, ''));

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
      const isFinish = (url: URL) => url.origin === finishUrl.origin && url.pathname === finishUrl.pathname;
      // A code in the address is enough: the page behind it may be a slow one, or lead somewhere else.
      const check = (address: string) => {
        const url = new URL(address);
        const code = isFinish(url) && this.page.read(url, '');
        if (code) setImmediate(() => this.active?.finish(code)); // not while the page is still navigating
      };
      webContents.on('will-redirect', (event) => check(event.url));
      webContents.on('did-navigate', (_event, address) => check(address));
      webContents.on('did-finish-load', () => {
        const url = new URL(webContents.getURL());
        if (!isFinish(url)) return;
        void webContents.executeJavaScript('document.body.innerText').then(
          (text: unknown) => {
            const code = this.page.read(url, String(text));
            if (code) this.active?.finish(code);
            else settle(() => reject(new AppError('unavailable', `${this.page.name} did not return a sign-in code. Try again.`, true)));
          },
          () => settle(() => reject(new AppError('unavailable', `The ${this.page.name} sign-in page could not be read.`, true))),
        );
      });
      webContents.on('did-fail-load', (_event, code, _text, _url, isMainFrame) => {
        // -3 is an aborted load, which happens during normal redirects.
        if (isMainFrame && code !== -3) settle(() => reject(new AppError('unavailable', `The ${this.page.name} sign-in page could not be opened.`, true)));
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
