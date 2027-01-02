import { type CSSProperties, type KeyboardEvent, type PointerEvent, useEffect, useRef } from 'react';
import { colourText } from '@/lib/colour-names';
import { hsvOf } from '@/lib/colour-space';

// The hue and saturation of a colour on a round wheel: red at the top and the hue clockwise around it, white in the
// centre and full colour at the edge. The wheel keeps full brightness, so it stays usable when the chosen colour is
// black. The handle is one tab stop: Left and Right turn the hue by 1 degree, Page Up and Page Down by 15, and Up and
// Down change the saturation by 1 percent.

interface ColourWheelProps {
  /** Degrees, from 0 up to but not including 360. */
  readonly hue: number;
  /** 0 to 1. */
  readonly saturation: number;
  /** The chosen colour with its brightness, `#rrggbb`. */
  readonly colour: string;
  readonly onPick: (hue: number, saturation: number) => void;
  /** The colours to mark, `#rrggbb`. */
  readonly used: ReadonlySet<string>;
  /** Moves the focus to the handle when the wheel appears. */
  readonly focusOnMount: boolean;
}

/** The change of hue in degrees and of saturation that a key makes. */
const keySteps: Readonly<Record<string, readonly [hue: number, saturation: number]>> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  PageDown: [-15, 0],
  PageUp: [15, 0],
  ArrowDown: [0, -0.01],
  ArrowUp: [0, 0.01],
};

const turned = (hue: number) => (hue + 360) % 360;

/** Where a hue and saturation stand in the wheel's box. */
function place(hue: number, saturation: number): { readonly left: string; readonly top: string } {
  const angle = (hue * Math.PI) / 180;
  return { left: `${50 + 50 * saturation * Math.sin(angle)}%`, top: `${50 - 50 * saturation * Math.cos(angle)}%` };
}

export function ColourWheel({ hue, saturation, colour, onPick, used, focusOnMount }: ColourWheelProps) {
  const handle = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focusOnMount) handle.current?.focus();
  }, [focusOnMount]);

  const pickAt = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const right = (event.clientX - box.left) / (box.width / 2) - 1;
    const down = (event.clientY - box.top) / (box.height / 2) - 1;
    const distance = Math.hypot(right, down);
    // The centre has no angle, so the hue stays.
    onPick(distance === 0 ? hue : turned((Math.atan2(right, -down) * 180) / Math.PI), Math.min(1, distance));
  };

  const pressKey = (event: KeyboardEvent) => {
    const step = keySteps[event.key];
    if (step === undefined || event.ctrlKey || event.metaKey || event.altKey) return;
    event.preventDefault();
    onPick(turned(hue + step[0]), Math.min(1, Math.max(0, saturation + step[1])));
  };

  const at = place(hue, saturation);
  return (
    <div
      data-slot="colour-wheel"
      // The margin holds the touch area of a handle at the edge, apart from the slider's thumb.
      className="relative mx-auto my-1 size-44 touch-none rounded-full outline-1 outline-category-outline colour-wheel select-none pointer-coarse:mt-3 pointer-coarse:mb-7"
      onPointerDown={(event) => {
        if (event.button !== 0 || !event.isPrimary) return;
        // The press would otherwise take the focus away from the handle again.
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        handle.current?.focus();
        pickAt(event);
      }}
      onPointerMove={(event) => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) pickAt(event);
      }}
    >
      {[...used].map((hex) => {
        const marked = hsvOf(hex, 0);
        const mark = place(marked.hue, marked.saturation);
        return (
          <span
            key={hex}
            aria-hidden="true"
            data-slot="colour-wheel-mark"
            className="pointer-events-none absolute top-(--y) left-(--x) size-2 -translate-1/2 rounded-full colour-mark"
            style={{ '--x': mark.left, '--y': mark.top } as CSSProperties}
          />
        );
      })}
      <div
        ref={handle}
        role="slider"
        tabIndex={0}
        aria-label="Hue and saturation"
        aria-valuemin={0}
        aria-valuemax={359}
        aria-valuenow={Math.round(hue) % 360}
        aria-valuetext={colourText(colour)}
        onKeyDown={pressKey}
        // The touch area is 48 px, so it stays at least 44 px where Firefox snaps the handle to whole pixels.
        className="group/handle absolute top-(--y) left-(--x) size-5 -translate-1/2 cursor-pointer outline-hidden after:absolute after:top-1/2 after:left-1/2 after:size-8 after:-translate-1/2 pointer-coarse:after:size-12"
        style={{ '--x': at.left, '--y': at.top } as CSSProperties}
      >
        <span className="block size-5 rounded-full bg-(--picked-colour) colour-handle ring-ring transition-shadow duration-150 group-focus-visible/handle:ring-4" />
      </div>
    </div>
  );
}
