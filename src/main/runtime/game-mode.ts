import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { onDeckX } from './deck-buttons';
import { childEnv } from './env';
import { startPadMouse } from './pad-mouse';
import type { Runner } from './spawn';
import { STEAM_UI, watchSteamInput } from './steam-input';

/** Steam's own layout for the desktop: trackpad and right stick as a mouse. */
const DESKTOP_LAYOUT = '413080';
/** For a single line of text, so Enter closes it. */
const KEYBOARD = 'steam://open/keyboard?XPosition=0&YPosition=0&Width=0&Height=0&Mode=0';
const TIMEOUT = 5_000;
/** The EA App ignores clicks for several seconds after its window appears. */
const CLICK_TRIES = 20;
/** For Steam to load the layouts and write down which. */
const SETTLE = 700;
const layoutCommand = (app: string) => ['-ifrunning', `steam://forceinputappid/${app}`];

/** A window that draws its own maximise button. */
export interface MaximisableWindow {
  title: string;
  /** Leaves out sign-in and other small windows with the same title. */
  minWidth: number;
  /** The middle of the button, from the window's top right corner. */
  button: { right: number; top: number };
}

/** What only Steam's Game Mode can do. Everything here is a convenience, so failures are ignored. */
export class GameMode {
  private readonly active: boolean;
  private mouse = false;
  private stopWatching = () => {};
  /** Counts changes, so that work for an earlier one can tell that it is late. */
  private turn = 0;
  /** Steam's keyboard or one of its menus is open. */
  private steamHasInput = false;
  private layout = '';
  private changing = false;
  private readonly steamLog: string;
  private opening = false;

  constructor(
    private readonly run: Runner,
    private readonly env: NodeJS.ProcessEnv = process.env,
    private readonly runNow: typeof spawnSync = spawnSync,
    private readonly poll = 1_500,
    private readonly watchX: typeof onDeckX = onDeckX,
    private readonly startPad: typeof startPadMouse = startPadMouse,
    private readonly settle = SETTLE,
    private readonly watchSteam: typeof watchSteamInput = watchSteamInput,
  ) {
    this.steamLog = join(env['HOME'] ?? '', '.local/share/Steam/logs/controller_ui.txt');
    this.active = env['XDG_CURRENT_DESKTOP'] === 'gamescope';
  }

  /**
   * Lets the next window come to the front. Choosing a window in the Steam menu pins it, and then
   * anything we start would stay hidden behind it. The setting lives on Game Mode's first display.
   */
  async showNextWindow(): Promise<void> {
    const name = 'GAMESCOPECTRL_BASELAYER_WINDOW';
    await this.attempt('xprop', ['-display', ':0', '-root', '-f', name, '32c', '-set', name, '0']);
  }

  /** For programs made for a mouse. Lasts until `useGamepad`, whichever window is in front. */
  async useMouse(): Promise<void> {
    if (!this.active) return;
    const watching = this.mouse;
    this.mouse = true;
    const turn = watching ? this.turn : ++this.turn;
    if (!watching) this.steamHasInput = false;
    this.layout = '';
    await this.applyLayout();
    if (watching) return;
    const pressed = () => void this.openKeyboard();
    this.watch(await this.watchX(pressed).catch(() => () => {}), turn);
    await sleep(this.settle);
    if (!this.mouse || turn !== this.turn) return;
    const pad = await this.startPad(pressed, DESKTOP_LAYOUT, this.steamLog).catch(() => undefined);
    if (pad) this.watch(() => pad.stop(), turn);
    const steamInput = (steam: boolean) => {
      if (!this.mouse || turn !== this.turn) return;
      this.steamHasInput = steam;
      pad?.pause(steam);
      void this.applyLayout();
    };
    this.watch(await this.watchSteam(steamInput, this.run).catch(() => () => {}), turn);
  }

  /**
   * The mouse layout, or Steam's own while its keyboard or a menu is open: with an empty layout an
   * Xbox controller could not choose any letters.
   */
  private async applyLayout(): Promise<void> {
    if (this.changing) return; // the loop below notices
    this.changing = true;
    for (;;) {
      const wanted = this.steamHasInput ? STEAM_UI : DESKTOP_LAYOUT;
      if (!this.mouse || wanted === this.layout) break;
      this.layout = wanted;
      await this.attempt('steam', layoutCommand(wanted));
    }
    this.changing = false;
  }

  /** Remembers how to stop something, or stops it at once if the mouse is no longer wanted. */
  private watch(stop: () => void, turn: number): void {
    if (!this.mouse || turn !== this.turn) return stop();
    const before = this.stopWatching;
    this.stopWatching = () => {
      before();
      stop();
      this.stopWatching = () => {};
    };
  }

  /**
   * Steam only shows its keyboard for the app that is running, and drops the request when the
   * layout makes it come from another one. So X does nothing by itself, nor does Steam + X.
   */
  private async openKeyboard(): Promise<void> {
    if (this.opening || this.steamHasInput) return; // X deletes a letter then
    this.opening = true;
    const app = this.env['SteamAppId'];
    // Steam ignores the second one if the keyboard is already open.
    await this.attempt('steam', ['-ifrunning', KEYBOARD]);
    if (app && /^[1-9]\d*$/.test(app)) await this.attempt('steam', ['-ifrunning', `${KEYBOARD}&AppID=${app}`]);
    this.opening = false;
  }

  async useGamepad(): Promise<void> {
    if (!this.mouse) return;
    this.mouse = false;
    this.stopWatching();
    // Ending the override alone keeps the layout until another window comes to the front.
    const app = this.env['SteamAppId'];
    if (app && /^[1-9]\d*$/.test(app)) await this.attempt('steam', layoutCommand(app));
    await this.endOverride();
  }

  /** Also for one that was left behind by a crash. */
  async endOverride(): Promise<void> {
    await this.attempt('steam', layoutCommand('0'));
  }

  /** When the app closes there is no time to wait for anything. */
  endOverrideNow(): void {
    if (!this.mouse) return;
    this.mouse = false;
    this.stopWatching();
    this.runNow('steam', layoutCommand('0'), { env: childEnv(this.env), stdio: 'ignore', timeout: TIMEOUT });
  }

  /**
   * Maximises a window whenever it first appears, until the signal. Game Mode zooms out for pop-ups
   * that reach over the edge of a smaller window, so the picture would keep changing size.
   */
  async keepMaximised(wanted: MaximisableWindow, signal: AbortSignal): Promise<void> {
    if (!this.active) return;
    const tries = new Map<string, number>();
    const ask = async (command: string, ...args: string[]) => (await this.run(command, args, { signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT)]) })).stdout;
    while (!signal.aborted) {
      try {
        // Only while it is in front: otherwise the click would land on another window.
        const id = / = (\d+)/.exec(await ask('xprop', '-display', ':0', '-root', 'GAMESCOPE_FOCUSED_WINDOW'))?.[1];
        const tried = tries.get(id ?? '') ?? 0;
        if (id && tried < CLICK_TRIES && (await ask('xdotool', 'getwindowname', id)).trim() === wanted.title) {
          const box = await ask('xdotool', 'getwindowgeometry', '--shell', id);
          const [x, y, width, height] = ['X', 'Y', 'WIDTH', 'HEIGHT'].map((name) => Number(new RegExp(`^${name}=(-?\\d+)$`, 'm').exec(box)?.[1]));
          const [screenWidth, screenHeight] = (await ask('xdotool', 'getdisplaygeometry')).trim().split(' ').map(Number);
          if (width! >= wanted.minWidth) {
            const full = width! >= screenWidth! && height! >= screenHeight!;
            // Once it has been full size, the user may make it smaller again.
            tries.set(id, full ? CLICK_TRIES : tried + 1);
            if (!full) await ask('xdotool', 'mousemove', String(x! + width! - wanted.button.right), String(y! + wanted.button.top), 'sleep', '0.3', 'click', '1');
          }
        }
        await sleep(this.poll, undefined, { signal });
      } catch {
        if (!signal.aborted) await sleep(this.poll, undefined, { signal }).catch(() => {});
      }
    }
  }

  private async attempt(command: string, args: string[]): Promise<void> {
    if (!this.active) return;
    await this.run(command, args, { signal: AbortSignal.timeout(TIMEOUT) }).catch(() => {});
  }
}
