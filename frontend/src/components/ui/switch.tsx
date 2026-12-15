import { Switch as SwitchPrimitive } from 'radix-ui';
import type * as React from 'react';
import { cn } from '@/lib/utils';

// Inventory changes (docs/mockup/README.md): the mockup's 36 × 20 track, unchecked in
// `muted-foreground` instead of `input` so it stays visible on a card, a `bg-card` thumb that
// slides over 150 ms, a 44 × 44 hit area, one size, and no label-focus classes, so the
// switch's own focus ring always shows.

function Switch({ className, ...props }: React.ComponentProps<typeof SwitchPrimitive.Root>) {
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      className={cn(
        'peer group/switch relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border border-transparent transition-[background-color,box-shadow] duration-150 outline-none after:absolute after:-inset-x-1 after:-inset-y-3 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 data-checked:bg-primary data-unchecked:bg-muted-foreground data-disabled:cursor-not-allowed data-disabled:opacity-50',
        className,
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        className="pointer-events-none block size-4 rounded-full bg-card shadow-sm ring-0 transition-[translate,background-color] duration-150 ease-[cubic-bezier(0.2,0,0,1)] data-checked:translate-x-4 data-checked:bg-primary-foreground data-unchecked:translate-x-0.5"
      />
    </SwitchPrimitive.Root>
  );
}

export { Switch };
