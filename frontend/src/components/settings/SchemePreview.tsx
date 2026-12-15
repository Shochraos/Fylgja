import type { ColourScheme } from '@/lib/colour-schemes';

/**
 * A small picture of the app in one colour scheme: sidebar, title, button,
 * chart bars. It carries its own `data-scheme`, so its tokens show that scheme
 * inside any active one, in the current light or dark variant.
 */
export function SchemePreview({ scheme }: { readonly scheme: ColourScheme }) {
  return (
    <span
      data-slot="scheme-preview"
      data-scheme={scheme}
      className="flex h-16 w-full overflow-hidden rounded-md bg-background ring-1 ring-border"
      aria-hidden="true"
    >
      <span className="flex w-1/5 flex-col gap-1 bg-sidebar p-1.5">
        <span className="h-1.5 w-full rounded-full bg-sidebar-primary" />
        <span className="h-1.5 w-full rounded-full bg-sidebar-accent" />
        <span className="h-1.5 w-2/3 rounded-full bg-sidebar-accent" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col justify-between gap-1 p-1.5">
        <span className="flex items-center justify-between gap-2">
          <span className="h-1.5 w-1/3 rounded-full bg-foreground" />
          <span className="h-3 w-1/4 rounded-sm bg-primary" />
        </span>
        <span className="flex h-7 items-end gap-1 bg-card px-1 pt-1">
          <span className="h-full flex-1 bg-chart-1" />
          <span className="h-3/4 flex-1 bg-chart-2" />
          <span className="h-1/2 flex-1 bg-chart-3" />
          <span className="h-2/3 flex-1 bg-chart-4" />
          <span className="h-1/3 flex-1 bg-chart-5" />
          <span className="h-1/2 flex-1 bg-muted" />
        </span>
      </span>
    </span>
  );
}
