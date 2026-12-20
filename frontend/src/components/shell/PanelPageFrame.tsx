import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { useMediaQuery } from '@/hooks/use-media-query';
import { usePanelOpen } from '@/lib/page-panel';
import type { RoutePanel } from '@/lib/route-meta';
import { PageFrame } from './PageFrame';
import { PagePanel, PagePanelTrigger } from './PagePanel';
import { type LayoutEditEntry, PageLayoutEdit } from './page-layout-edit';
import { PagePanelOpener } from './page-panel-opener';

interface PanelPageFrameProps {
  readonly title: string;
  readonly panel: RoutePanel;
  readonly children: ReactNode;
}

/**
 * The frame of a page with a right panel. From 1280 px the sliders button docks
 * or hides the panel and the choice is kept per page; below, it opens a sheet.
 */
export function PanelPageFrame({ title, panel, children }: PanelPageFrameProps) {
  const docked = useMediaQuery('(min-width: 80rem)');
  const shown = usePanelOpen(panel.page);
  const [sheetOpen, setSheetOpen] = useState(false);
  // What the page offers to the panel's Edit layout button.
  const [layoutEdit, offerLayoutEdit] = useState<LayoutEditEntry | null>(null);
  // Where the focus goes when edit mode ends: the docked panel's Edit layout button, else the page heading.
  const editButton = useRef<HTMLButtonElement | null>(null);
  const heading = useRef<HTMLHeadingElement | null>(null);
  const panelShown = docked && shown.open;
  // Crossing into the docked width leaves no sheet behind.
  useEffect(() => {
    if (docked) setSheetOpen(false);
  }, [docked]);

  const layoutEditLink = useMemo(
    () => ({
      // Below 1280 px the sheet covers the page being edited, so it closes first.
      entry:
        layoutEdit === null
          ? null
          : {
              available: layoutEdit.available,
              start: () => {
                if (!docked) setSheetOpen(false);
                layoutEdit.start();
              },
            },
      offer: offerLayoutEdit,
      button: editButton,
      returnFocus: () => {
        const button = panelShown ? editButton.current : null;
        (button ?? heading.current)?.focus();
      },
    }),
    [layoutEdit, docked, panelShown],
  );

  const { Content } = panel;
  // Page content opens the panel the way the sliders button does, but never hides it.
  const openPanel = () => {
    if (!docked) setSheetOpen(true);
    else if (!shown.open) shown.setOpen(true);
  };
  return (
    <PageLayoutEdit value={layoutEditLink}>
      <PageFrame
        title={title}
        titleRef={heading}
        panelTrigger={
          <PagePanelTrigger
            expanded={docked ? shown.open : sheetOpen}
            controlsPanel={docked}
            onClick={() => (docked ? shown.setOpen(!shown.open) : setSheetOpen(true))}
          />
        }
        panel={
          <PagePanel docked={docked} shown={shown.open} sheetOpen={sheetOpen} onSheetOpenChange={setSheetOpen}>
            <Content />
          </PagePanel>
        }
      >
        <PagePanelOpener value={openPanel}>{children}</PagePanelOpener>
      </PageFrame>
    </PageLayoutEdit>
  );
}
