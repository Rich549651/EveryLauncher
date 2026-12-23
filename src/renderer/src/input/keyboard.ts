import type { Action } from './actions';

const KEYS: Record<string, Action> = {
  ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right',
  Enter: 'accept', Escape: 'back', x: 'quick', y: 'filter', q: 'prevTab', e: 'nextTab',
};
const REPEATS: ReadonlySet<Action> = new Set<Action>(['up', 'down', 'left', 'right']);

export function listenKeyboard(emit: (action: Action) => void, isEditing: () => boolean): () => void {
  const onKey = (event: KeyboardEvent) => {
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    const action = KEYS[event.key.length === 1 ? event.key.toLowerCase() : event.key];
    if (!action) return;
    // While typing, only Enter and Escape are ours.
    if (isEditing() && action !== 'accept' && action !== 'back') return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat || REPEATS.has(action)) emit(action);
  };
  window.addEventListener('keydown', onKey, true);
  return () => window.removeEventListener('keydown', onKey, true);
}
