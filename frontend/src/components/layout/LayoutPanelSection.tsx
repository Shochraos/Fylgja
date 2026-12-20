import { PagePanelSection } from '@/components/shell/PagePanel';
import { useLayoutEditButton, useLayoutEditEntry } from '@/components/shell/page-layout-edit';
import { Button } from '@/components/ui/button';

/**
 * The page panel's first section: Edit layout starts the page's edit mode. It is unavailable while the page shows no
 * card grid (first run, a failure, loading, no forecast yet), while a page reset runs and while the page is editing.
 */
export function LayoutPanelSection() {
  const entry = useLayoutEditEntry();
  const button = useLayoutEditButton();
  return (
    <PagePanelSection title="Layout">
      <Button
        ref={button}
        type="button"
        variant="outline"
        size="sm"
        className="self-start"
        aria-disabled={entry?.available !== true}
        onClick={() => entry?.start()}
      >
        Edit layout
      </Button>
    </PagePanelSection>
  );
}
