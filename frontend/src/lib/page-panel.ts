import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useStoredViewOptions, type ViewPage } from './view-options';

// Whether a page's right panel is docked (from 1280 px). The dashboard and
// categories pages keep it as `panelOpen` in their stored view options, saved
// like any other option (`view-options.ts`); the forecast page keeps it for
// this session only.

export type PanelPage = ViewPage | 'forecast';

interface SessionPanel {
  readonly panelOpen: boolean;
}

export interface PanelOpen {
  readonly open: boolean;
  readonly setOpen: (open: boolean) => void;
}

// A page shows its panel until its options say otherwise.
const defaultOpen = true;

const sessionPanelKey = ['view-options', 'forecast'] as const;

function storedPageOf(page: PanelPage): ViewPage | null {
  return page === 'forecast' ? null : page;
}

export function usePanelOpen(page: PanelPage): PanelOpen {
  const queryClient = useQueryClient();
  // Both reads run on every page, so the hook order holds while the shell moves between pages.
  const stored = useStoredViewOptions(storedPageOf(page));
  // The forecast entry lives only in this cache, which sign-out clears.
  const session = useQuery({
    queryKey: sessionPanelKey,
    queryFn: (): SessionPanel => ({ panelOpen: defaultOpen }),
    enabled: page === 'forecast',
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: Number.POSITIVE_INFINITY,
  });

  if (page === 'forecast') {
    return {
      open: session.data?.panelOpen ?? defaultOpen,
      setOpen: (open) => queryClient.setQueryData<SessionPanel>(sessionPanelKey, { panelOpen: open }),
    };
  }
  return {
    open: stored.options?.panelOpen ?? defaultOpen,
    setOpen: (open) => stored.change({ panelOpen: open }),
  };
}
