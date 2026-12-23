import { type QueryClient, useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { InferResponseType } from 'hono/client';
import { type Api, api } from './api';
import { ApiError, apiError } from './api-errors';

// A page's stored view options (`dashboard`, `categories`, `forecast`): one
// cached read answer per page under `['view-options', page]`, the options beside
// the page's default card layout, read by the page's cards, its panel and the
// panel toggle alike. Saves settle the options only and keep the default layout,
// so a change to `layout: null` shows the default at once. Every change shows at
// once and saves the whole object; saves of one page share a mutation key and scope, so they reach the
// server in click order. When the last pending save fails, the page goes back
// to the options the server last confirmed (the pattern of `preference-change.ts`).
// A change while a reset runs is ignored: it would build on the options the
// reset removes. A finished reset drops the cached options, so until a read
// answers there is nothing to change or save, and the page shows the failed
// read with a retry.

export type ViewPage = 'dashboard' | 'categories' | 'forecast';

type ViewOptionsAnswer = InferResponseType<Api['api']['preferences']['views'][':page']['$get'], 200>;

type AnyViewOptions = ViewOptionsAnswer['options'];

/** A page's card layout: the cards on its wide grid and their one-column order. */
export type CardLayout = ViewOptionsAnswer['defaultLayout'];
export type LayoutCard = CardLayout['cards'][number];

export type DashboardViewOptions = Extract<AnyViewOptions, { history: unknown }>;
export type CategoriesViewOptions = Extract<AnyViewOptions, { groupSmallShares: unknown }>;
export type ForecastViewOptions = Extract<AnyViewOptions, { horizon: unknown }>;
export type ViewOptions<P extends ViewPage> = P extends 'dashboard'
  ? DashboardViewOptions
  : P extends 'categories'
    ? CategoriesViewOptions
    : ForecastViewOptions;

export interface ViewOptionsControl<O> {
  /** The options shown now; `undefined` until the first read answers. */
  readonly options: O | undefined;
  /** The page's default layout, which `layout: null` stands for; `undefined` until the first read answers. */
  readonly defaultLayout: CardLayout | undefined;
  /** The layout the page shows: the stored one, else the default; `undefined` until the first read answers. */
  readonly layout: CardLayout | undefined;
  /** Shows `next` merged into the cached options at once and saves the whole object; ignored while a reset runs. */
  readonly change: (next: Partial<O>) => void;
  /** Puts the page back to its defaults: deletes the stored options, then reads them again. */
  readonly reset: () => void;
  /** A reset is waiting or under way. */
  readonly resetting: boolean;
  /** The first read failed; `retry` reads again. */
  readonly isError: boolean;
  /** Why the read failed; `null` while it has not. */
  readonly error: Error | null;
  readonly retry: () => void;
}

export function viewOptionsQueryKey(page: ViewPage) {
  return ['view-options', page] as const;
}

const mutationKeyOf = (page: ViewPage) => ['view-options', page] as const;

/** Per query client and page: the options the server last confirmed, kept while saves are pending. */
const confirmedOptions = new WeakMap<QueryClient, Map<ViewPage, AnyViewOptions>>();

function confirmedOf(queryClient: QueryClient): Map<ViewPage, AnyViewOptions> {
  let confirmed = confirmedOptions.get(queryClient);
  if (confirmed === undefined) {
    confirmed = new Map();
    confirmedOptions.set(queryClient, confirmed);
  }
  return confirmed;
}

/** Saves of `page` waiting or under way, the calling one included while its callbacks run. */
function pendingSaves(queryClient: QueryClient, page: ViewPage): number {
  return queryClient.isMutating({ mutationKey: mutationKeyOf(page) });
}

/** Resets of `page` waiting or under way. */
function pendingResets(queryClient: QueryClient, page: ViewPage): number {
  return queryClient.isMutating({ mutationKey: mutationKeyOf(page), predicate: isReset });
}

/** Any failure, a network one included, is an `ApiError`. */
async function asApiFailure<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    throw error instanceof ApiError ? error : new ApiError('unknown');
  }
}

async function readAnswer(page: ViewPage): Promise<ViewOptionsAnswer> {
  const response = await api.api.preferences.views[':page'].$get({ param: { page } });
  if (response.status !== 200) throw await apiError(response);
  return response.json();
}

function cachedOptions(queryClient: QueryClient, page: ViewPage): AnyViewOptions | undefined {
  return queryClient.getQueryData<ViewOptionsAnswer>(viewOptionsQueryKey(page))?.options;
}

/** Puts `options` into the cached answer, keeping its default layout; nothing while no answer is cached. */
function cacheOptions(queryClient: QueryClient, page: ViewPage, options: AnyViewOptions): void {
  queryClient.setQueryData<ViewOptionsAnswer>(viewOptionsQueryKey(page), (answer) =>
    answer === undefined ? undefined : { ...answer, options },
  );
}

function writeOptions(page: ViewPage, options: AnyViewOptions): Promise<AnyViewOptions> {
  return asApiFailure(async () => {
    const response = await api.api.preferences.views[':page'].$put({ param: { page }, json: options });
    if (response.status !== 200) throw await apiError(response);
    return (await response.json()).options;
  });
}

function deleteOptions(page: ViewPage): Promise<void> {
  return asApiFailure(async () => {
    // The API's write guard refuses a write without a JSON content type; hc adds it only for a `json` body.
    const response = await api.api.preferences.views[':page'].$delete(
      { param: { page } },
      { headers: { 'Content-Type': 'application/json' } },
    );
    if (response.status !== 204) throw await apiError(response);
  });
}

function settleSaved(queryClient: QueryClient, page: ViewPage, options: AnyViewOptions): void {
  const confirmed = confirmedOf(queryClient);
  confirmed.set(page, options);
  // A later change settles the page.
  if (pendingSaves(queryClient, page) > 1) return;
  confirmed.delete(page);
  const queryKey = viewOptionsQueryKey(page);
  // A read that started before the save would answer the old options.
  void queryClient.cancelQueries({ queryKey });
  cacheOptions(queryClient, page, options);
}

function settleFailed(queryClient: QueryClient, page: ViewPage): void {
  if (pendingSaves(queryClient, page) > 1) return;
  const confirmed = confirmedOf(queryClient);
  const options = confirmed.get(page);
  confirmed.delete(page);
  if (options !== undefined) cacheOptions(queryClient, page, options);
  void queryClient.invalidateQueries({ queryKey: viewOptionsQueryKey(page) });
}

type SaveRequest = { readonly kind: 'put'; readonly options: AnyViewOptions } | { readonly kind: 'reset' };

/** Whether a save of the page is a reset. */
function isReset({ state }: { readonly state: { readonly variables: unknown } }): boolean {
  return (state.variables as SaveRequest | undefined)?.kind === 'reset';
}

/** The first save of a run remembers what the server confirmed before it. */
function rememberConfirmed(queryClient: QueryClient, page: ViewPage, current: AnyViewOptions): void {
  if (pendingSaves(queryClient, page) === 0) confirmedOf(queryClient).set(page, current);
}

/** Whether a save of the options of `page` is waiting or under way. */
export function useViewOptionsSaving(page: ViewPage): boolean {
  return useIsMutating({ mutationKey: mutationKeyOf(page) }) > 0;
}

/** The stored view options of `page`. */
export function useStoredViewOptions(page: ViewPage): ViewOptionsControl<AnyViewOptions> {
  const queryClient = useQueryClient();
  const queryKey = viewOptionsQueryKey(page);
  const query = useQuery({ queryKey, queryFn: () => readAnswer(page) });
  const save = useMutation<AnyViewOptions | null, ApiError, SaveRequest>({
    mutationKey: mutationKeyOf(page),
    scope: { id: `view-options:${page}` },
    mutationFn: (request) => (request.kind === 'put' ? writeOptions(page, request.options) : deleteOptions(page).then(() => null)),
    onSuccess: (saved) => {
      if (saved !== null) return settleSaved(queryClient, page, saved);
      // A reset answers no body: the defaults come from the next read, unless a later change settles the page.
      if (pendingSaves(queryClient, page) > 1) return;
      confirmedOf(queryClient).delete(page);
      // Forget the old options: a failed reread must leave nothing a change could save back.
      return queryClient.resetQueries({ queryKey });
    },
    onError: () => settleFailed(queryClient, page),
  });
  const resets = useIsMutating({ mutationKey: mutationKeyOf(page), predicate: isReset });

  const options = query.data?.options;
  const defaultLayout = query.data?.defaultLayout;
  return {
    options,
    defaultLayout,
    layout: options?.layout ?? defaultLayout,
    change: (next) => {
      // The cache, not this render's options: a second change before the next render builds on the first.
      const current = cachedOptions(queryClient, page);
      if (current === undefined || pendingResets(queryClient, page) > 0) return;
      rememberConfirmed(queryClient, page, current);
      void queryClient.cancelQueries({ queryKey });
      // `next` holds keys of the page's own options only, so the merge keeps the page's shape.
      const changed = { ...current, ...next } as AnyViewOptions;
      cacheOptions(queryClient, page, changed);
      save.mutate({ kind: 'put', options: changed });
    },
    reset: () => {
      const current = cachedOptions(queryClient, page);
      if (current === undefined) return;
      rememberConfirmed(queryClient, page, current);
      save.mutate({ kind: 'reset' });
    },
    resetting: resets > 0,
    isError: query.isError,
    error: query.error,
    retry: () => void query.refetch(),
  };
}

/** The stored view options of `page`, typed for that page. */
export function useViewOptions<P extends ViewPage>(page: P): ViewOptionsControl<ViewOptions<P>> {
  // The API answers the options of the page it is asked for.
  return useStoredViewOptions(page) as unknown as ViewOptionsControl<ViewOptions<P>>;
}
