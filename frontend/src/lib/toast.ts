import { useSyncExternalStore } from 'react';

// The app's one toast at a time (ruling 14): a new toast replaces the one
// showing, and its action with it. Any code can show one; the signed-in
// layout renders it.

export interface ToastAction {
  /** The button text; also the screen reader's alternative text. */
  readonly label: string;
  readonly onAction: () => void;
  /**
   * Hands the focus back to the page once the action has closed the toast. Radix leaves it on the
   * empty toast list otherwise; it runs only while the focus is there (or nowhere).
   */
  readonly returnFocus?: () => void;
}

export interface ToastContent {
  readonly title: string;
  readonly tone: 'success' | 'failure';
  readonly action?: ToastAction;
}

export interface ShownToast extends ToastContent {
  /** Changes with every toast, so a replacement starts its own timer. */
  readonly id: number;
}

let current: ShownToast | null = null;
let nextId = 1;
const listeners = new Set<() => void>();

function publish(next: ShownToast | null): void {
  current = next;
  for (const listener of listeners) listener();
}

/** Shows `content`, replacing any toast that is showing. */
export function showToast(content: ToastContent): void {
  publish({ ...content, id: nextId++ });
}

/** Closes the toast `id` if it is still the one showing. */
export function closeToast(id: number): void {
  if (current?.id === id) publish(null);
}

/** Closes the toast that is showing; `false` when there is none. */
export function closeShownToast(): boolean {
  if (current === null) return false;
  publish(null);
  return true;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The toast showing, or `null`. */
export function useShownToast(): ShownToast | null {
  return useSyncExternalStore(
    subscribe,
    () => current,
    () => null,
  );
}
