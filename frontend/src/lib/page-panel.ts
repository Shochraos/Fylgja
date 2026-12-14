import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { InferResponseType } from 'hono/client';
import { type Api, api } from './api';
import { apiError } from './api-errors';

// Whether a page's right panel is docked (from 1280 px). The dashboard and
// categories pages keep it in the user's stored view options; the forecast page
// keeps it for this session only.

export type PanelPage = 'dashboard' | 'categories' | 'forecast';

type StoredPage = Exclude<PanelPage, 'forecast'>;

type ViewOptions = InferResponseType<Api['api']['preferences']['views'][':page']['$get'], 200>['options'];

interface PanelEntry {
  readonly panelOpen: boolean;
  /** The page's stored view options; `null` for a page that stores none. */
  readonly options: ViewOptions | null;
}

export interface PanelOpen {
  readonly open: boolean;
  readonly setOpen: (open: boolean) => void;
}

// A page shows its panel until the stored options say otherwise.
const defaultOpen = true;

function isStored(page: PanelPage): page is StoredPage {
  return page !== 'forecast';
}

async function readEntry(page: PanelPage): Promise<PanelEntry> {
  if (!isStored(page)) return { panelOpen: defaultOpen, options: null };
  const response = await api.api.preferences.views[':page'].$get({ param: { page } });
  if (response.status !== 200) throw await apiError(response);
  const { options } = await response.json();
  return { panelOpen: options.panelOpen, options };
}

async function writeOptions({ page, options }: { page: StoredPage; options: ViewOptions }): Promise<void> {
  const response = await api.api.preferences.views[':page'].$put({ param: { page }, json: options });
  if (response.status !== 200) throw await apiError(response);
}

export function usePanelOpen(page: PanelPage): PanelOpen {
  const queryClient = useQueryClient();
  const queryKey = ['view-options', page] as const;
  // The forecast entry lives only in this cache, which sign-out clears.
  const entry = useQuery({
    queryKey,
    queryFn: () => readEntry(page),
    ...(isStored(page) ? {} : { staleTime: Number.POSITIVE_INFINITY, gcTime: Number.POSITIVE_INFINITY }),
  });
  const save = useMutation({
    mutationFn: writeOptions,
    // A refused write leaves the panel as the server has it.
    onError: () => queryClient.invalidateQueries({ queryKey }),
  });

  const current = entry.data;
  return {
    open: current?.panelOpen ?? defaultOpen,
    setOpen: (open) => {
      if (current === undefined) return;
      // The PUT replaces the page's whole options object, so send it back with only `panelOpen` changed.
      const options = current.options === null ? null : { ...current.options, panelOpen: open };
      queryClient.setQueryData<PanelEntry>(queryKey, { panelOpen: open, options });
      if (options !== null && isStored(page)) save.mutate({ page, options });
    },
  };
}
