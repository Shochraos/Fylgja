import type * as React from 'react';
import { cn } from '@/lib/utils';

// Inventory change: `bg-card` fill, 16px text below `md` so iOS does not zoom,
// focus as border plus ring instead of the outline, 44 px under `pointer: coarse`; a file
// input's button is a small secondary chip (`file:` classes), centred by the block padding
// (28 px chip in 34 px, or 42 px under `pointer: coarse`, inside the border).
function Input({ className, type, ...props }: React.ComponentProps<'input'>) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(
        'flex h-9 w-full min-w-0 rounded-md border border-input bg-card px-3 py-0.75 text-base shadow-xs transition-[border-color,box-shadow] duration-150 outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/35 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 pointer-coarse:min-h-11 pointer-coarse:py-1.75 md:text-sm file:mr-3 file:h-7 file:rounded-sm file:border-0 file:bg-secondary file:px-2.5 file:text-sm file:font-medium file:text-secondary-foreground',
        className,
      )}
      {...props}
    />
  );
}

export { Input };
