import { describe, expect, it } from 'vitest';
import { createDeduper } from '../../src/renderer/src/input/actions';
import { GamepadReader, type PadState } from '../../src/renderer/src/input/gamepad';
import { pickInDirection, type Box } from '../../src/renderer/src/input/geometry';

const pad = (pressed: number[] = [], x = 0, y = 0): PadState[] => [
  { buttons: Array.from({ length: 16 }, (_, i) => ({ pressed: pressed.includes(i) })), axes: [x, y] },
];
const ready = () => {
  const reader = new GamepadReader();
  reader.poll(pad(), 0);
  return reader;
};

describe('gamepad', () => {
  it('fires buttons once per press', () => {
    const reader = ready();
    expect(reader.poll(pad([0]), 10)).toEqual(['accept']);
    expect(reader.poll(pad([0]), 2000)).toEqual([]);
    expect(reader.poll(pad([4]), 2010)).toEqual(['prevTab']);
  });
  it('repeats directions after a delay', () => {
    const reader = ready();
    expect(reader.poll(pad([13]), 0)).toEqual(['down']);
    expect(reader.poll(pad([13]), 399)).toEqual([]);
    expect(reader.poll(pad([13]), 400)).toEqual(['down']);
    expect(reader.poll(pad([13]), 450)).toEqual([]);
    expect(reader.poll(pad([13]), 490)).toEqual(['down']);
  });
  it('uses a deadzone with hysteresis', () => {
    const reader = ready();
    expect(reader.poll(pad([], 0.45), 0)).toEqual([]);
    expect(reader.poll(pad([], 0.6), 1)).toEqual(['right']);
    expect(reader.poll(pad([], 0.4), 2)).toEqual([]);
    expect(reader.poll(pad([], 0.6), 3)).toEqual([]);
    reader.poll(pad([], 0.2), 4);
    expect(reader.poll(pad([], 0.6), 5)).toEqual(['right']);
  });
  it('ignores anything held while focus returns until it is released', () => {
    const reader = ready();
    reader.reset();
    expect(reader.poll(pad([0, 13]), 0)).toEqual([]);
    expect(reader.poll(pad([0, 13]), 5000)).toEqual([]);
    reader.poll(pad(), 5001);
    expect(reader.poll(pad([0, 13]), 5002)).toEqual(['accept', 'down']);
  });
});

it('drops the same action from both devices at once, but not real repeats', () => {
  let now = 0;
  const isNew = createDeduper(() => now);
  expect(isNew('accept', 'gamepad')).toBe(true);
  now = 20;
  expect(isNew('accept', 'keyboard')).toBe(false);
  expect(isNew('accept', 'gamepad')).toBe(true);
  now = 100;
  expect(isNew('accept', 'keyboard')).toBe(true);
});

it('moves by rows and columns, including into a short last row', () => {
  const at = (col: number, row: number): Box => ({ left: col * 200, right: col * 200 + 180, top: row * 300, bottom: row * 300 + 270 });
  const boxes = [at(0, 0), at(1, 0), at(2, 0), at(0, 1)];
  expect(pickInDirection(at(0, 0), boxes, 'right')).toBe(1);
  expect(pickInDirection(at(2, 0), boxes, 'down')).toBe(3);
  expect(pickInDirection(at(0, 1), boxes, 'right')).toBe(-1);
  expect(pickInDirection(at(0, 1), boxes, 'up')).toBe(0);
});
