import { useMatches } from '@tanstack/react-router';
import type { ComponentType } from 'react';
import type { PanelPage } from './page-panel';

// What a route under the app shell tells the shell: its page title (the
// header's h1) and, for pages with settings, the content of the right panel.
// Routes set it as `staticData`; the deepest route that sets a field wins.

export interface RoutePanel {
  readonly page: PanelPage;
  readonly Content: ComponentType;
}

declare module '@tanstack/react-router' {
  interface StaticDataRouteOption {
    title?: string;
    panel?: RoutePanel;
  }
}

export interface RouteMeta {
  readonly title: string;
  readonly panel: RoutePanel | undefined;
}

export function useRouteMeta(): RouteMeta {
  const matches = useMatches();
  let title = 'Finance Tracker';
  let panel: RoutePanel | undefined;
  for (const { staticData } of matches) {
    if (staticData.title !== undefined) title = staticData.title;
    if (staticData.panel !== undefined) panel = staticData.panel;
  }
  return { title, panel };
}
