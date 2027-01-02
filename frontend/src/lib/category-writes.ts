import { type QueryClient, useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from './api';
import { ApiError, apiError, reasonOf } from './api-errors';
import { type AutomaticSource, spendingQueryKey } from './category-reads';
import { categoriesQueryKey, categorySortingQueryKey, forecastQueryKey, transactionsQueryKey } from './dashboard-reads';
import { isSessionReason } from './session';

// The category writes and what each reads again (spec, Data): create, rename
// and a new colour change the categories; delete also returns bookings to
// Uncategorized, and an assignment moves bookings, so both change spending and
// the transactions, the dashboard's recent list and uncategorised count
// included, and the forecast, whose transfers and income follow the
// categories. Both change how many payees the user has sorted, which the
// automatic categories count. Each write stays busy until those reads are
// refreshed.

// The API's write guard refuses a write without a JSON content type; hc adds
// it itself only when a call has a `json` body.
const jsonHeaders = { headers: { 'Content-Type': 'application/json' } };

/** The most bookings one assignment request takes (`maxAssignedBookings` in backend/src/categories/category-rules.ts). */
export const maxAssignedBookings = 500;

type Root = readonly unknown[];

function readAgain(queryClient: QueryClient, roots: readonly Root[]): Promise<unknown> {
  return Promise.all(roots.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
}

/** What bookings in another category change. */
export const movedQueryRoots: readonly Root[] = [spendingQueryKey, transactionsQueryKey, forecastQueryKey];

export interface NewCategory {
  readonly name: string;
  /** `#rrggbb`. */
  readonly colour: string;
}

/** Adds a category; answers its ID. */
export function useCreateCategory() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (category: NewCategory): Promise<{ readonly id: string }> => {
      const response = await api.api.categories.$post({ json: { name: category.name, colour: category.colour } });
      if (response.status !== 201) throw await apiError(response);
      return await response.json();
    },
    onSuccess: () => readAgain(queryClient, [categoriesQueryKey]),
  });
}

export interface CategoryChange {
  readonly id: string;
  readonly name?: string;
  readonly colour?: string;
}

/** Renames a category or changes its colour; only the fields given change. */
export function useUpdateCategory() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, ...change }: CategoryChange) => {
      const response = await api.api.categories[':id'].$patch({ param: { id }, json: change });
      if (response.status !== 204) throw await apiError(response);
    },
    onSuccess: () => readAgain(queryClient, [categoriesQueryKey]),
  });
}

/** Deletes a category; its bookings return to Uncategorized. */
export function useDeleteCategory() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const response = await api.api.categories[':id'].$delete({ param: { id } }, jsonHeaders);
      if (response.status !== 204) throw await apiError(response);
    },
    onSuccess: () => readAgain(queryClient, [categoriesQueryKey, ...movedQueryRoots, categorySortingQueryKey]),
  });
}

export interface Assignment {
  readonly bookings: readonly string[];
  /** `null` returns the bookings to Uncategorized. */
  readonly categoryId: string | null;
  /** Puts an automatic category back, as an undo does; without it the category is the user's choice. */
  readonly source?: AutomaticSource | undefined;
}

async function assign({ bookings, categoryId, source }: Assignment): Promise<void> {
  const response = await api.api.categories.assignments.$put({ json: { bookings: [...bookings], categoryId, source } });
  if (response.status !== 204) throw await apiError(response);
}

function requestsOf(groups: readonly Assignment[]): Assignment[] {
  return groups.flatMap(({ bookings, ...choice }) =>
    Array.from({ length: Math.ceil(bookings.length / maxAssignedBookings) }, (_, index) => ({
      ...choice,
      bookings: bookings.slice(index * maxAssignedBookings, (index + 1) * maxAssignedBookings),
    })),
  );
}

/** What an assignment saved: bookings counted per request that went through or failed. */
export interface AssignmentOutcome {
  readonly saved: number;
  readonly failed: number;
  /** The bookings of the requests that went through. */
  readonly savedBookings: readonly string[];
  /** The first failure; `null` when every request went through. */
  readonly error: ApiError | null;
}

/**
 * Puts each group's bookings into its category: one assignment, or several,
 * as an undo and a confirmation send them, with one request per group. Every
 * request runs to its end (`Promise.allSettled`) and the outcome says how many
 * bookings were saved and which failure came first; a session-ending reason is
 * thrown at once instead, so the session handling takes over. Spending and the
 * transactions are read again either way, because some requests may have gone
 * through. `onSaved` gets each group with its saved bookings before those reads.
 */
export function useAssignCategory(onSaved?: (saved: readonly Assignment[]) => void) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (groups: readonly Assignment[]): Promise<AssignmentOutcome> => {
      const requests = requestsOf(groups);
      const results = await Promise.allSettled(requests.map(assign));
      const savedBookings: string[] = [];
      let failed = 0;
      let error: ApiError | null = null;
      for (const [index, result] of results.entries()) {
        const bookings = requests[index]?.bookings ?? [];
        if (result.status === 'fulfilled') {
          savedBookings.push(...bookings);
          continue;
        }
        const reason = reasonOf(result.reason);
        if (isSessionReason(reason)) throw result.reason;
        failed += bookings.length;
        error ??= result.reason instanceof ApiError ? result.reason : new ApiError(reason);
      }
      return { saved: savedBookings.length, failed, savedBookings, error };
    },
    onSettled: (outcome, _error, groups) => {
      const saved = new Set(outcome?.savedBookings);
      onSaved?.(groups.map((group) => ({ ...group, bookings: group.bookings.filter((id) => saved.has(id)) })));
      return readAgain(queryClient, [...movedQueryRoots, categorySortingQueryKey]);
    },
  });
}
