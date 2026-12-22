import type { VariantProps } from 'class-variance-authority';
import { ToggleGroup as ToggleGroupPrimitive } from 'radix-ui';
import * as React from 'react';
import { toggleVariants } from '@/components/ui/toggle';
import { cn } from '@/lib/utils';

// Inventory changes (docs/frontend.md): `rounded-md` like the other controls, and
// the gap set from `data-spacing` (0, 1 or 2) instead of an inline `--gap` style.
// With `spacing={0}` and `variant="outline"` the items join into one bordered group.
// Added `pairs`: four joined items stand two by two in a card narrower than 36rem.

const ToggleGroupContext = React.createContext<
  VariantProps<typeof toggleVariants> & {
    spacing?: 0 | 1 | 2;
    orientation?: 'horizontal' | 'vertical';
  }
>({
  size: 'default',
  variant: 'default',
  spacing: 2,
  orientation: 'horizontal',
});

function ToggleGroup({
  className,
  variant,
  size,
  spacing = 2,
  orientation = 'horizontal',
  pairs = false,
  children,
  ...props
}: React.ComponentProps<typeof ToggleGroupPrimitive.Root> &
  VariantProps<typeof toggleVariants> & {
    spacing?: 0 | 1 | 2;
    orientation?: 'horizontal' | 'vertical';
    pairs?: boolean;
  }) {
  return (
    <ToggleGroupPrimitive.Root
      data-slot="toggle-group"
      data-variant={variant}
      data-size={size}
      data-spacing={spacing}
      data-orientation={orientation}
      data-pairs={pairs || undefined}
      className={cn(
        'group/toggle-group flex w-fit flex-row items-center gap-2 rounded-md data-vertical:flex-col data-vertical:items-stretch data-[spacing=0]:gap-0 data-[spacing=1]:gap-1 @max-xl/card:data-pairs:grid @max-xl/card:data-pairs:grid-cols-2',
        className,
      )}
      {...props}
    >
      <ToggleGroupContext.Provider value={{ variant, size, spacing, orientation }}>{children}</ToggleGroupContext.Provider>
    </ToggleGroupPrimitive.Root>
  );
}

function ToggleGroupItem({
  className,
  children,
  variant = 'default',
  size = 'default',
  ...props
}: React.ComponentProps<typeof ToggleGroupPrimitive.Item> & VariantProps<typeof toggleVariants>) {
  const context = React.useContext(ToggleGroupContext);

  return (
    <ToggleGroupPrimitive.Item
      data-slot="toggle-group-item"
      data-variant={context.variant || variant}
      data-size={context.size || size}
      data-spacing={context.spacing}
      className={cn(
        'shrink-0 group-data-[spacing=0]/toggle-group:rounded-none group-data-[spacing=0]/toggle-group:shadow-none focus:z-10 focus-visible:z-10 group-data-horizontal/toggle-group:data-[spacing=0]:first:rounded-l-md group-data-vertical/toggle-group:data-[spacing=0]:first:rounded-t-md group-data-horizontal/toggle-group:data-[spacing=0]:last:rounded-r-md group-data-vertical/toggle-group:data-[spacing=0]:last:rounded-b-md group-data-horizontal/toggle-group:data-[spacing=0]:data-[variant=outline]:border-l-0 group-data-vertical/toggle-group:data-[spacing=0]:data-[variant=outline]:border-t-0 group-data-horizontal/toggle-group:data-[spacing=0]:data-[variant=outline]:first:border-l group-data-vertical/toggle-group:data-[spacing=0]:data-[variant=outline]:first:border-t',
        // The classes above round and border a single row; two rows need the corners and edges of a square.
        '@max-xl/card:group-data-pairs/toggle-group:nth-1:rounded-bl-none! @max-xl/card:group-data-pairs/toggle-group:nth-2:rounded-tr-md! @max-xl/card:group-data-pairs/toggle-group:nth-3:rounded-bl-md! @max-xl/card:group-data-pairs/toggle-group:nth-3:border-t-0! @max-xl/card:group-data-pairs/toggle-group:nth-3:border-l! @max-xl/card:group-data-pairs/toggle-group:nth-4:rounded-tr-none! @max-xl/card:group-data-pairs/toggle-group:nth-4:border-t-0!',
        toggleVariants({
          variant: context.variant || variant,
          size: context.size || size,
        }),
        className,
      )}
      {...props}
    >
      {children}
    </ToggleGroupPrimitive.Item>
  );
}

export { ToggleGroup, ToggleGroupItem };
