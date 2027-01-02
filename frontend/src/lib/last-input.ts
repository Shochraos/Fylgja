// Whether the user last pressed a key or the pointer. A browser shows the focus
// ring after typing in a field even when the next step was a click, so this
// tells a focus the keyboard moved from one a click gave back.

let byKey = false;

if (typeof document !== 'undefined') {
  document.addEventListener('keydown', () => (byKey = true), { capture: true });
  document.addEventListener('pointerdown', () => (byKey = false), { capture: true });
}

export function lastInputWasKey(): boolean {
  return byKey;
}
