import { cva, type VariantProps } from 'class-variance-authority';
import { Slot } from 'radix-ui';
import type * as React from 'react';
import { cn } from '@/lib/utils';

// Inventory changes: press scale 0.96 over 150 ms, 44 px touch target under
// `pointer: coarse`, the global focus outline instead of a ring, the app's own variants.
const buttonVariants = cva(
  "inline-flex shrink-0 items-center justify-center gap-2 rounded-md text-sm font-medium whitespace-nowrap select-none transition-[background-color,color,border-color,scale] duration-150 ease-[cubic-bezier(0.2,0,0,1)] active:scale-96 disabled:pointer-events-none disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50 pointer-coarse:min-h-11 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: 'bg-primary text-primary-foreground shadow-xs hover:bg-primary/90',
        secondary: 'bg-secondary text-secondary-foreground hover:bg-secondary/70',
        outline: 'border border-input bg-card text-foreground shadow-xs hover:bg-accent hover:text-accent-foreground',
        ghost: 'text-foreground hover:bg-accent hover:text-accent-foreground aria-expanded:bg-accent aria-expanded:text-accent-foreground',
        destructive: 'bg-destructive text-destructive-foreground hover:bg-destructive/90',
        link: 'text-primary underline-offset-4 hover:underline',
      },
      size: {
        default: 'h-9 px-4',
        sm: 'h-8 gap-1.5 px-3',
        lg: 'h-10 px-6',
        icon: 'size-9 pointer-coarse:min-w-11',
        'icon-sm': 'size-8 pointer-coarse:min-w-11',
      },
    },
    compoundVariants: [{ variant: 'link', className: 'h-auto px-0 pointer-coarse:min-h-0' }],
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
);

/**
 * Cancels the click in the capture phase, so no `onClick` runs, an `asChild`
 * child's included, and neither does the form submission that a submit button
 * or Enter in a field would start.
 */
function ignoreClick(event: React.MouseEvent<HTMLButtonElement>) {
  event.preventDefault();
  event.stopPropagation();
}

// A busy button takes `aria-disabled` instead of `disabled`: a disabled button
// loses the focus, so keyboard users lose their place and a dialog it opens
// cannot return the focus to it. While `aria-disabled` is true, clicks do nothing.
function Button({
  className,
  variant = 'default',
  size = 'default',
  asChild = false,
  onClick,
  onClickCapture,
  'aria-disabled': ariaDisabled,
  ...props
}: React.ComponentProps<'button'> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean;
  }) {
  const Comp = asChild ? Slot.Root : 'button';
  const inactive = ariaDisabled === true || ariaDisabled === 'true';

  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={cn(buttonVariants({ variant, size, className }))}
      aria-disabled={inactive || undefined}
      onClickCapture={inactive ? ignoreClick : onClickCapture}
      onClick={inactive ? undefined : onClick}
      {...props}
    />
  );
}

export { Button, buttonVariants };
