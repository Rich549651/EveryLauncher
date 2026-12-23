import type { Action, Direction } from './actions';

export interface PadState {
  buttons: readonly { pressed: boolean }[];
  axes: readonly number[];
}

const BUTTONS: [number, Action][] = [
  [0, 'accept'], [1, 'back'], [2, 'quick'], [3, 'filter'], [4, 'prevTab'], [5, 'nextTab'],
];
const DPAD: [number, Direction][] = [[12, 'up'], [13, 'down'], [14, 'left'], [15, 'right']];
const PRESS = 0.5;
const RELEASE = 0.35;
const REPEAT_DELAY = 400;
const REPEAT_EVERY = 90;

/** Turns polled controller state into actions. Pure, so it can be tested without a controller. */
export class GamepadReader {
  private held = new Set<Action>();
  private stick: Direction | null = null;
  private direction: Direction | null = null;
  private repeatAt = 0;
  /** Buttons already down on the first poll (or after regaining focus) must be released first. */
  private primed = false;

  reset(): void {
    this.primed = false;
  }

  poll(pads: readonly PadState[], now: number): Action[] {
    const down = new Set(BUTTONS.filter(([i]) => pads.some((p) => p.buttons[i]?.pressed)).map(([, action]) => action));
    const dpad = DPAD.find(([i]) => pads.some((p) => p.buttons[i]?.pressed))?.[1] ?? null;
    this.stick = this.readStick(pads);
    const direction = dpad ?? this.stick;

    const actions: Action[] = [];
    if (!this.primed) {
      this.primed = true;
      this.repeatAt = Infinity;
    } else {
      for (const action of down) if (!this.held.has(action)) actions.push(action);
      if (direction && direction !== this.direction) {
        actions.push(direction);
        this.repeatAt = now + REPEAT_DELAY;
      } else if (direction && now >= this.repeatAt) {
        actions.push(direction);
        this.repeatAt = now + REPEAT_EVERY;
      }
    }
    this.held = down;
    this.direction = direction;
    return actions;
  }

  private readStick(pads: readonly PadState[]): Direction | null {
    let x = 0;
    let y = 0;
    for (const { axes } of pads) {
      if (Math.abs(axes[0] ?? 0) > Math.abs(x)) x = axes[0]!;
      if (Math.abs(axes[1] ?? 0) > Math.abs(y)) y = axes[1]!;
    }
    const along = { up: -y, down: y, left: -x, right: x };
    if (this.stick && along[this.stick] > RELEASE) return this.stick; // hysteresis
    if (Math.max(Math.abs(x), Math.abs(y)) < PRESS) return null;
    if (Math.abs(x) > Math.abs(y)) return x > 0 ? 'right' : 'left';
    return y > 0 ? 'down' : 'up';
  }
}

export function listenGamepad(emit: (action: Action) => void, always: () => boolean): () => void {
  const reader = new GamepadReader();
  let frame = 0;
  const tick = (now: number) => {
    frame = requestAnimationFrame(tick);
    // A running game owns the controller while our window is not focused.
    if (!document.hasFocus() && !always()) return reader.reset();
    const pads = navigator.getGamepads().filter((pad) => pad !== null);
    reader.poll(pads, now).forEach(emit);
  };
  frame = requestAnimationFrame(tick);
  return () => cancelAnimationFrame(frame);
}
