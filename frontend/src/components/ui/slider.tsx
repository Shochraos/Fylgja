import { Slider as SliderPrimitive } from 'radix-ui';
import { type ComponentProps, useMemo } from 'react';
import { cn } from '@/lib/utils';

// Inventory changes (docs/mockup/README.md): the mockup's sizes and tokens, a 6 px `muted` track and a 16 px
// thumb filled with `card` and ringed in `primary` with a small shadow (stock: a 4 px track and a 12 px thumb
// filled with a raw white); the thumb's touch area grows to 16 px around it. Added `thumbProps`, passed to every
// thumb, because the thumb carries the slider role and so its name and `aria-valuetext`; a `className` in it
// replaces the thumb's classes. Added `trackClassName` and `rangeClassName`, merged into the track's and the
// range's classes, for a scale whose track is its own picture (the category hue picker).

type SliderProps = ComponentProps<typeof SliderPrimitive.Root> & {
  readonly thumbProps?: ComponentProps<typeof SliderPrimitive.Thumb>;
  readonly trackClassName?: string;
  readonly rangeClassName?: string;
};

function Slider({ className, defaultValue, value, min = 0, max = 100, thumbProps, trackClassName, rangeClassName, ...props }: SliderProps) {
  const values = useMemo(
    () => (Array.isArray(value) ? value : Array.isArray(defaultValue) ? defaultValue : [min, max]),
    [value, defaultValue, min, max],
  );

  return (
    <SliderPrimitive.Root
      data-slot="slider"
      defaultValue={defaultValue}
      value={value}
      min={min}
      max={max}
      className={cn(
        'relative flex w-full touch-none items-center select-none data-disabled:opacity-50 data-vertical:h-full data-vertical:min-h-40 data-vertical:w-auto data-vertical:flex-col',
        className,
      )}
      {...props}
    >
      <SliderPrimitive.Track
        data-slot="slider-track"
        className={cn(
          'relative grow overflow-hidden rounded-full bg-muted data-horizontal:h-1.5 data-horizontal:w-full data-vertical:h-full data-vertical:w-1.5',
          trackClassName,
        )}
      >
        <SliderPrimitive.Range
          data-slot="slider-range"
          className={cn('absolute bg-primary select-none data-horizontal:h-full data-vertical:w-full', rangeClassName)}
        />
      </SliderPrimitive.Track>
      {values.map((_, index) => (
        <SliderPrimitive.Thumb
          data-slot="slider-thumb"
          // biome-ignore lint/suspicious/noArrayIndexKey: stock shadcn; a thumb is its position in the value list.
          key={index}
          className="relative block size-4 shrink-0 rounded-full border border-primary bg-card shadow-sm ring-ring/50 transition-[color,box-shadow] select-none after:absolute after:-inset-4 hover:ring-3 focus-visible:ring-3 focus-visible:outline-hidden active:ring-3 disabled:pointer-events-none disabled:opacity-50"
          {...thumbProps}
        />
      ))}
    </SliderPrimitive.Root>
  );
}

export { Slider };
