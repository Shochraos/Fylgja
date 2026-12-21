import { SlidersHorizontalIcon, XIcon } from 'lucide-react';
import { type ReactNode, type RefObject, useId } from 'react';
import { Button } from '@/components/ui/button';
import { Sheet, SheetClose, SheetContent, SheetTitle } from '@/components/ui/sheet';

// The right panel that holds a page's settings: docked beside `main` from
// 1280 px, a sheet from the right below that.

const panelId = 'page-panel';

interface PagePanelProps {
  /** Whether the viewport is wide enough (1280 px) to dock the panel. */
  readonly docked: boolean;
  /** Docked mode: whether the user keeps the panel shown. */
  readonly shown: boolean;
  /** Sheet mode: whether the sheet is open. */
  readonly sheetOpen: boolean;
  readonly onSheetOpenChange: (open: boolean) => void;
  readonly children: ReactNode;
}

export function PagePanel({ docked, shown, sheetOpen, onSheetOpenChange, children }: PagePanelProps) {
  if (docked) {
    if (!shown) return null;
    // In the page row beside `main`, it sticks under the header, also when something above the header
    // (the product ID banner) has scrolled away, and scrolls on its own. `z-20` keeps a card dragged past the
    // grid in layout edit mode under it, and it stays under the `z-30` header.
    return (
      <aside
        id={panelId}
        aria-label="Page settings"
        className="sticky top-14 z-20 h-below-header w-80 shrink-0 self-start overflow-y-auto border-l bg-background"
      >
        {children}
      </aside>
    );
  }
  return (
    <Sheet open={sheetOpen} onOpenChange={onSheetOpenChange}>
      <SheetContent side="right" showCloseButton={false} aria-describedby={undefined} className="w-80">
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
          <div className="flex h-14 shrink-0 items-center justify-between border-b pr-2 pl-4">
            <SheetTitle>Page settings</SheetTitle>
            <SheetClose asChild>
              <Button type="button" variant="ghost" size="icon" aria-label="Close page settings">
                <XIcon aria-hidden="true" strokeWidth={1.75} />
              </Button>
            </SheetClose>
          </div>
          {children}
        </div>
      </SheetContent>
    </Sheet>
  );
}

interface PagePanelSectionProps {
  readonly title: string;
  /**
   * Makes the heading a focus target outside the tab order, for an action
   * that removes the control that had the focus (a deleted row's menu).
   */
  readonly headingRef?: RefObject<HTMLHeadingElement | null>;
  /** A control beside the heading, such as an add button. */
  readonly action?: ReactNode;
  readonly children: ReactNode;
}

/** One titled group of settings in the panel. */
export function PagePanelSection({ title, headingRef, action, children }: PagePanelSectionProps) {
  const headingId = useId();
  const heading =
    headingRef === undefined ? (
      <h2 id={headingId} className="text-base font-semibold">
        {title}
      </h2>
    ) : (
      <h2 id={headingId} ref={headingRef} tabIndex={-1} className="text-base font-semibold outline-none">
        {title}
      </h2>
    );
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-4 border-b p-4 last:border-b-0">
      {action === undefined ? (
        heading
      ) : (
        <div className="flex items-center justify-between gap-2">
          {heading}
          {action}
        </div>
      )}
      {children}
    </section>
  );
}

interface PagePanelTriggerProps {
  readonly expanded: boolean;
  /** Docked mode names the panel it shows and hides; the sheet manages its own relation. */
  readonly controlsPanel: boolean;
  readonly onClick: () => void;
}

/** The header's sliders button: hides and shows the docked panel, or opens the sheet. */
export function PagePanelTrigger({ expanded, controlsPanel, onClick }: PagePanelTriggerProps) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      aria-label="Toggle page settings"
      aria-expanded={expanded}
      {...(controlsPanel && expanded ? { 'aria-controls': panelId } : {})}
      onClick={onClick}
    >
      <SlidersHorizontalIcon aria-hidden="true" strokeWidth={1.75} />
    </Button>
  );
}
