import { RadioGroup as RadioGroupPrimitive } from 'radix-ui';
import { type MouseEvent, useEffect, useRef } from 'react';
import { categorySwatch, colourSlotList } from '@/lib/category-colours';
import { cn } from '@/lib/utils';

// The ten category colours as one radio group (mockup `ColorSwatchGroup`):
// arrow keys move and choose, each swatch is named “Colour N”, and a
// colour another category uses says so.

type GroupName = { readonly 'aria-label': string } | { readonly 'aria-labelledby': string };

type ColorSwatchGroupProps = GroupName & {
  /** The chosen slot, 1 to 10. */
  readonly value: number;
  readonly onValueChange: (slot: number) => void;
  /** Slots other categories use. */
  readonly used: ReadonlySet<number>;
  /** Moves the focus to the chosen swatch when the group appears. */
  readonly focusOnMount?: boolean;
  /** A swatch was clicked with a pointer (arrow keys choose too, without this). */
  readonly onPointerPick?: () => void;
};

export function ColorSwatchGroup({ value, onValueChange, used, focusOnMount = false, onPointerPick, ...name }: ColorSwatchGroupProps) {
  const group = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focusOnMount) group.current?.querySelector<HTMLElement>('[role=radio][data-state=checked]')?.focus();
  }, [focusOnMount]);
  return (
    <RadioGroupPrimitive.Root
      ref={group}
      {...name}
      value={String(value)}
      onValueChange={(next) => onValueChange(Number(next))}
      loop
      className="grid w-fit grid-cols-5 gap-1"
    >
      {colourSlotList.map((slot) => (
        <RadioGroupPrimitive.Item
          key={slot}
          value={String(slot)}
          aria-label={used.has(slot) ? `Colour ${slot}, in use` : `Colour ${slot}`}
          onClick={(event: MouseEvent) => {
            // A click Radix starts for an arrow key has no pointer behind it (`detail` 0).
            if (event.detail > 0) onPointerPick?.();
          }}
          className="inline-flex size-8 items-center justify-center rounded-full border border-transparent transition-colors duration-150 hover:border-input data-checked:border-foreground pointer-coarse:size-11"
        >
          <span aria-hidden="true" className={cn('size-5 rounded-full', categorySwatch(slot))} />
        </RadioGroupPrimitive.Item>
      ))}
    </RadioGroupPrimitive.Root>
  );
}
