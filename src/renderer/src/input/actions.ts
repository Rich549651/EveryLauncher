export type Direction = 'up' | 'down' | 'left' | 'right';
export type Action = Direction | 'accept' | 'back' | 'quick' | 'filter' | 'prevTab' | 'nextTab';
export type Source = 'keyboard' | 'gamepad';

const DUPLICATE_MS = 50;

/** Drops an action that arrives from the other device at the same moment (Steam Input can send both). */
export function createDeduper(now: () => number = () => performance.now()) {
  let last: { action: Action; source: Source; at: number } | undefined;
  return (action: Action, source: Source): boolean => {
    const at = now();
    if (last && last.action === action && last.source !== source && at - last.at < DUPLICATE_MS) return false;
    last = { action, source, at };
    return true;
  };
}
