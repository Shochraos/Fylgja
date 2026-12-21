import { RadioGroup as RadioGroupPrimitive } from 'radix-ui';
import { type CSSProperties, type KeyboardEvent, type MouseEvent, useEffect, useRef } from 'react';
import { Slider } from '@/components/ui/slider';
import { hueText, maxHue, presetHues } from '@/lib/category-colours';

// A category's colour as a hue (spec rulings 6 to 10): a scale from 0 to 359
// with the chosen colour beside it and a mark for each hue another category
// uses, then the ten quick picks as one radio group. The scale changes only
// the form's value; the form saves on Add or Save. Arrow keys step 1, Page Up
// and Page Down 15, Home and End go to the ends.

type GroupName = { readonly 'aria-label': string } | { readonly 'aria-labelledby': string };

type HuePickerProps = GroupName & {
  /** The chosen hue, 0 to 359. */
  readonly value: number;
  readonly onValueChange: (hue: number) => void;
  /** Hues other own categories use. */
  readonly used: ReadonlySet<number>;
  /** Moves the focus to the scale's thumb when the picker appears. */
  readonly focusOnMount?: boolean;
  /** A quick pick was clicked with a pointer (arrow keys choose too, without this). */
  readonly onPointerPick?: () => void;
};

/** Radix's Page Up and Page Down step is ten steps; the scale's is 15 degrees. */
const pageStep = 15;

const clamp = (hue: number) => Math.min(maxHue, Math.max(0, hue));

export function HuePicker({ value, onValueChange, used, focusOnMount = false, onPointerPick, ...name }: HuePickerProps) {
  const root = useRef<HTMLFieldSetElement>(null);
  useEffect(() => {
    if (!focusOnMount) return;
    // Radix hides the thumb until it has registered it, one render after the first; focus it after that.
    const frame = requestAnimationFrame(() => root.current?.querySelector<HTMLElement>('[role=slider]')?.focus());
    return () => cancelAnimationFrame(frame);
  }, [focusOnMount]);

  const pageKey = (event: KeyboardEvent) => {
    if (event.key !== 'PageUp' && event.key !== 'PageDown') return;
    // Handled here, so Radix leaves the key alone.
    event.preventDefault();
    onValueChange(clamp(value + (event.key === 'PageUp' ? pageStep : -pageStep)));
  };

  return (
    <fieldset
      ref={root}
      {...name}
      className="flex w-full min-w-0 flex-col gap-3"
      // `bg-category` reads the hue; the swatch and the thumb's dot take the chosen one from here.
      style={{ '--category-hue': value } as CSSProperties}
    >
      <div className="flex items-center gap-3">
        <span data-slot="hue-swatch" aria-hidden="true" className="size-8 shrink-0 rounded-full bg-category shadow-xs" />
        {/* Room for the thumb's dot, which stands over the scale's ends at 0 and 359. */}
        <div className="relative min-w-0 flex-1 px-2.5">
          <Slider
            min={0}
            max={maxHue}
            step={1}
            value={[value]}
            onValueChange={([hue]) => {
              if (hue !== undefined) onValueChange(hue);
            }}
            onKeyDown={pageKey}
            trackClassName="hue-scale data-horizontal:h-3"
            rangeClassName="hidden"
            thumbProps={{
              'aria-label': 'Hue',
              'aria-valuetext': hueText(value),
              // One pixel wide, so Radix keeps the thumb's centre where the pointer maps the value: a
              // drag back to where it started gives the hue it started with. The dot and the touch area
              // around it stand outside that pixel; under a coarse pointer the area is 48 px, so it stays
              // at least 44 px where Firefox snaps the sub-pixel thumb to whole pixels.
              className:
                'group/thumb relative block h-5 w-px outline-hidden select-none after:absolute after:top-1/2 after:left-1/2 after:size-8 after:-translate-1/2 pointer-coarse:after:size-12',
              children: (
                <span className="pointer-events-none absolute top-1/2 left-1/2 size-5 -translate-1/2 rounded-full border-2 border-card bg-category shadow-sm ring-ring/50 transition-shadow duration-150 group-hover/thumb:ring-3 group-focus-visible/thumb:ring-3 group-active/thumb:ring-3" />
              ),
            }}
          />
          <div aria-hidden="true" className="pointer-events-none absolute inset-x-2.5 top-full h-1.5">
            {[...used].map((hue) => (
              <span
                key={hue}
                data-slot="hue-tick"
                className="absolute top-0 left-(--tick) h-1.5 w-0.5 -translate-x-1/2 rounded-full bg-muted-foreground"
                style={{ '--tick': `${(hue / maxHue) * 100}%` } as CSSProperties}
              />
            ))}
          </div>
        </div>
      </div>
      <RadioGroupPrimitive.Root
        aria-label="Preset colours"
        value={presetHues.includes(value) ? String(value) : ''}
        onValueChange={(next) => onValueChange(Number(next))}
        loop
        className="grid w-fit grid-cols-5 gap-1"
      >
        {presetHues.map((hue) => (
          <RadioGroupPrimitive.Item
            key={hue}
            value={String(hue)}
            aria-label={used.has(hue) ? `${hueText(hue)}, in use` : hueText(hue)}
            onClick={(event: MouseEvent) => {
              // A click Radix starts for an arrow key has no pointer behind it (`detail` 0).
              if (event.detail > 0) onPointerPick?.();
            }}
            className="inline-flex size-8 items-center justify-center rounded-full border border-transparent transition-colors duration-150 hover:border-input data-checked:border-foreground pointer-coarse:size-11"
          >
            <span aria-hidden="true" className="size-5 rounded-full bg-category" style={{ '--category-hue': hue } as CSSProperties} />
          </RadioGroupPrimitive.Item>
        ))}
      </RadioGroupPrimitive.Root>
    </fieldset>
  );
}
