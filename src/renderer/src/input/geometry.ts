import type { Direction } from './actions';

export interface Box { left: number; top: number; right: number; bottom: number }

const midX = (b: Box) => (b.left + b.right) / 2;
const midY = (b: Box) => (b.top + b.bottom) / 2;

/** Index of the best box in a direction, or -1. Left and right stay on the same row. */
export function pickInDirection(from: Box, boxes: readonly Box[], direction: Direction): number {
  let best = -1;
  let bestScore = Infinity;
  boxes.forEach((box, index) => {
    const horizontal = direction === 'left' || direction === 'right';
    const ahead = {
      left: from.left - box.right, right: box.left - from.right,
      up: from.top - box.bottom, down: box.top - from.bottom,
    }[direction];
    if (ahead < -2) return;
    const crossGap = horizontal
      ? Math.max(0, box.top - from.bottom, from.top - box.bottom)
      : Math.max(0, box.left - from.right, from.left - box.right);
    if (horizontal && crossGap > 0) return;
    const drift = horizontal ? Math.abs(midY(box) - midY(from)) : Math.abs(midX(box) - midX(from));
    // Distance ahead matters most, so a move never skips a closer row.
    const score = Math.max(0, ahead) * 4 + crossGap + drift * 0.1;
    if (score < bestScore) [best, bestScore] = [index, score];
  });
  return best;
}

export function pickNearest(from: Box, boxes: readonly Box[]): number {
  let best = -1;
  let bestDistance = Infinity;
  boxes.forEach((box, index) => {
    const distance = Math.hypot(midX(box) - midX(from), midY(box) - midY(from));
    if (distance < bestDistance) [best, bestDistance] = [index, distance];
  });
  return best;
}
