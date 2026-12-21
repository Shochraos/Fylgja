import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { SidebarInset, SidebarProvider } from '@/components/ui/sidebar';
import { TooltipProvider } from '@/components/ui/tooltip';
import { useMediaQuery } from '@/hooks/use-media-query';
import { useRouteMeta } from '@/lib/route-meta';
import { AppearanceSync } from './AppearanceSync';
import { AppSidebar } from './AppSidebar';
import { PageFrame } from './PageFrame';
import { PanelPageFrame } from './PanelPageFrame';
import { ProductIdBanner } from './ProductIdBanner';

/**
 * The signed-in app's layout: sidebar, the product ID banner for admins, header, the route's content and its
 * right panel, with the account's theme and colour scheme applied. The sidebar starts as a rail between 768 and 1023 px and
 * expanded from 1024 px; the header trigger changes it until the next crossing.
 */
export function AppShell({ children }: { readonly children: ReactNode }) {
  const wide = useMediaQuery('(min-width: 64rem)');
  const [expanded, setExpanded] = useState(wide);
  useEffect(() => setExpanded(wide), [wide]);
  const { title, panel } = useRouteMeta();
  // The title of a page without a panel, focused when the banner's link goes away with the focus on it.
  const heading = useRef<HTMLHeadingElement | null>(null);
  const focusTitle = useCallback(() => heading.current?.focus(), []);

  return (
    <TooltipProvider>
      <AppearanceSync />
      <SidebarProvider open={expanded} onOpenChange={setExpanded}>
        <a
          href="#main"
          className="sr-only z-50 rounded-md bg-primary px-4 py-2 text-primary-foreground focus:not-sr-only focus:fixed focus:top-3 focus:left-3"
        >
          Skip to content
        </a>
        <AppSidebar />
        <SidebarInset>
          <ProductIdBanner focusTitle={focusTitle} />
          {panel === undefined ? (
            <PageFrame title={title} titleRef={heading}>
              {children}
            </PageFrame>
          ) : (
            <PanelPageFrame title={title} panel={panel}>
              {children}
            </PanelPageFrame>
          )}
        </SidebarInset>
      </SidebarProvider>
    </TooltipProvider>
  );
}
