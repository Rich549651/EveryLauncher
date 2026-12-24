import { untrack } from 'svelte';
import type { Attachment } from 'svelte/attachments';
import { createDeduper, type Action, type Direction, type Source } from './actions';
import { listenGamepad } from './gamepad';
import { pickInDirection, pickNearest, type Box } from './geometry';
import { listenKeyboard } from './keyboard';

export type Hints = Partial<Record<'accept' | 'back' | 'quick' | 'filter', string>>;

export interface ScopeHandlers {
  back(): void;
  quick?(): void;
  filter?(): void;
  tab?(step: 1 | -1): void;
  hints(): Hints;
}

interface Scope {
  node: HTMLElement;
  handlers: ScopeHandlers;
  last: HTMLElement | null;
  lastBox: Box | null;
  /** The `data-group` around it: controls that replace each other. */
  group: Element | null;
}

const FOCUSABLE = 'button:not(:disabled), input:not(:disabled)';

// The last scope is active. Opening a dialog pushes one; closing it restores the one below.
let scopes = $state.raw<Scope[]>([]);
let editing = $state<HTMLInputElement | null>(null);
let wantContent = false;
/** Set while a store's own page has focus: the gamepad can then only go back. */
let backOnly = false;

export function setBackOnly(value: boolean): void {
  backOnly = value;
}

const top = () => scopes[scopes.length - 1];

export const input = {
  get hints(): Hints {
    return editing ? { accept: 'Done', back: 'Done' } : (top()?.handlers.hints() ?? {});
  },
  get editing() {
    return editing;
  },
};

function focusables(root: ParentNode): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.getClientRects().length > 0);
}

function focus(el: HTMLElement): void {
  el.focus({ preventScroll: true });
  el.scrollIntoView({ block: 'nearest' });
}

function focusStart(scope: Scope): void {
  const content = scope.node.querySelector<HTMLElement>('[data-content]');
  const root = content ?? scope.node;
  const auto = root.querySelector<HTMLElement>('[data-autofocus]');
  const target = auto && focusables(root).includes(auto) ? auto : focusables(root)[0];
  // Content may still be loading: hold focus somewhere useful and try again when it appears.
  wantContent = !target;
  const fallback = target ?? scope.node.querySelector<HTMLElement>('[aria-selected="true"]') ?? focusables(scope.node)[0];
  if (fallback) focus(fallback);
}

/** Moves focus to the start of the current screen, for example after switching tabs. */
export function focusContent(): void {
  const scope = top();
  if (scope) focusStart(scope);
}

/** Keeps focus alive when the focused element was removed, hidden or disabled. */
function repair(): void {
  const scope = top();
  if (!scope) return;
  if (wantContent) return focusStart(scope);
  const active = document.activeElement;
  const items = focusables(scope.node);
  if (active instanceof HTMLElement && items.includes(active)) return;
  const related = items.filter((el) => scope.group?.contains(el));
  const choices = related.length > 0 ? related : items;
  const near = scope.lastBox ? pickNearest(scope.lastBox, choices.map((el) => el.getBoundingClientRect())) : -1;
  if (near >= 0) focus(choices[near]!);
  else focusStart(scope);
}

/** Marks an element as a focus scope. */
export function focusScope(handlers: ScopeHandlers): Attachment<HTMLElement> {
  return (node) =>
    untrack(() => {
      const scope: Scope = { node, handlers, last: null, lastBox: null, group: null };
      scopes = [...scopes, scope];
      const remember = (event: FocusEvent) => {
        if (top() !== scope) return; // bubbled up from a dialog nested in this scope
        scope.last = event.target as HTMLElement;
        scope.lastBox = scope.last.getBoundingClientRect();
        scope.group = scope.last.closest('[data-group]');
      };
      node.addEventListener('focusin', remember);
      if (node instanceof HTMLDialogElement) node.showModal();
      focusStart(scope);
      return () => {
        node.removeEventListener('focusin', remember);
        if (node instanceof HTMLDialogElement) node.close();
        const wasTop = top() === scope;
        scopes = scopes.filter((s) => s !== scope);
        const below = top();
        if (!wasTop || !below) return;
        if (below.last && focusables(below.node).includes(below.last)) focus(below.last);
        else repair();
      };
    });
}

function move(direction: Direction): void {
  const scope = top();
  const from = document.activeElement;
  if (!scope || !(from instanceof HTMLElement) || !scope.node.contains(from)) return repair();
  const items = focusables(scope.node).filter((el) => el !== from);
  const pick = (list: HTMLElement[]) =>
    list[pickInDirection(from.getBoundingClientRect(), list.map((el) => el.getBoundingClientRect()), direction)];
  // Prefer the same scrolling area: rows scrolled out of view sit behind the tab bar.
  const area = from.closest('[data-scroll]');
  let target = (area && pick(items.filter((el) => area.contains(el)))) ?? pick(items.filter((el) => !area || !area.contains(el)));
  if (!target) {
    // Nothing further to focus, so let the page scroll to show any remaining text.
    if (direction === 'up' || direction === 'down') area?.scrollBy({ top: direction === 'up' ? -120 : 120 });
    return;
  }
  const tabs = target.closest('[role="tablist"]');
  if (tabs && !tabs.contains(from)) target = tabs.querySelector<HTMLElement>('[aria-selected="true"]') ?? target;
  focus(target);
}

function perform(action: Action): void {
  const scope = top();
  if (!scope || (backOnly && document.hasFocus() === false && action !== 'back')) return;
  wantContent = false;
  if (editing) {
    stopEditing();
    if (action === 'accept' || action === 'back') return;
  }
  switch (action) {
    case 'up': case 'down': case 'left': case 'right':
      return move(action);
    case 'accept': {
      const el = document.activeElement;
      if (!(el instanceof HTMLElement) || !scope.node.contains(el)) return repair();
      if (el instanceof HTMLInputElement) startEditing(el);
      else el.click();
      return;
    }
    case 'back': return scope.handlers.back();
    case 'quick': return scope.handlers.quick?.();
    case 'filter': return scope.handlers.filter?.();
    case 'prevTab': return scope.handlers.tab?.(-1);
    case 'nextTab': return scope.handlers.tab?.(1);
  }
}

export function startEditing(el: HTMLInputElement): void {
  editing = el;
  el.readOnly = false;
  el.focus();
}

export function stopEditing(): void {
  if (editing) editing.readOnly = true;
  editing = null;
}

/** Connects the keyboard and gamepad. Both produce the same actions. */
export function startInput(): () => void {
  const isNew = createDeduper();
  const emit = (source: Source) => (action: Action) => {
    if (isNew(action, source)) perform(action);
  };
  const stops = [listenKeyboard(emit('keyboard'), () => editing !== null), listenGamepad(emit('gamepad'), () => backOnly)];
  const observer = new MutationObserver(repair);
  observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled'] });
  return () => {
    stops.forEach((stop) => stop());
    observer.disconnect();
  };
}
