import { useCallback, useEffect, useRef } from 'react';

/**
 * Runs work at once, or, while a pointer is pressed, after its click. A press moves the focus before it clicks: a field
 * that shows a message as it loses the focus would push the pressed button away, and the click would miss it.
 */
export function useAfterPress(): (work: () => void) => void {
  const pressed = useRef(false);
  const waiting = useRef<(() => void) | null>(null);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const press = (event: PointerEvent) => {
      // Another button clicks nothing, and its menu can keep the release from the page.
      if (event.button !== 0) return;
      clearTimeout(timer);
      pressed.current = true;
    };
    // The click follows the release in the same task.
    const release = () => {
      timer = setTimeout(() => {
        pressed.current = false;
        waiting.current?.();
        waiting.current = null;
      });
    };
    window.addEventListener('pointerdown', press, true);
    window.addEventListener('pointerup', release, true);
    window.addEventListener('pointercancel', release, true);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('pointerdown', press, true);
      window.removeEventListener('pointerup', release, true);
      window.removeEventListener('pointercancel', release, true);
    };
  }, []);
  return useCallback((work) => {
    if (pressed.current) waiting.current = work;
    else work();
  }, []);
}
