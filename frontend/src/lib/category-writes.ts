import { type QueryClient, useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from './api';
import { apiError, reasonOf } from './api-errors';
import { spendingQueryKey } from './category-reads';
import { categoriesQueryKey, transactionsQueryKey } from './dashboard-reads';
import { isSessionReason } from './session';

// The category writes and what each reads again (spec, Data): create, rename
// and recolour change the categories; delete also returns bookings to
// Uncategorized, and an assignment moves bookings, so both change spending and
// the transactions, the dashboard's recent list and uncategorised count
// included. Each write stays busy until those reads are refreshed.

// The API's write guard refuses a write without a JSON content type; hc adds
// it itself only when a call has a `json` body.
const jsonHeaders = { headers: { 'Content-Type': 'application/json' } };

/** The most bookings one assignment request takes (`maxAssignedBookings` in backend/src/categories/category-rules.ts). */
export const maxAssignedBookings = 500;

type Root = readonly unknown[];

function readAgain(queryClient: QueryClient, roots: readonly Root[]): Promise<unknown> {
  return Promise.all(roots.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
}

const movedRoots: readonly Root[] = [spendingQueryKey, transactionsQueryKey];

export interface NewCategory {
  readonly name: string;
  /** Colour slot 1 to 10. */
  readonly colour: number;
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
  readonly colour?: number;
}

/** Renames or recolours a category; only the fields given change. */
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
    onSuccess: () => readAgain(queryClient, [categoriesQueryKey, ...movedRoots]),
  });
}

export interface Assignment {
  readonly bookings: readonly string[];
  /** `null` returns the bookings to Uncategorized. */
  readonly categoryId: string | null;
}

async function assign(bookings: readonly string[], categoryId: string | null): Promise<void> {
  const response = await api.api.categories.assignments.$put({ json: { bookings: [...bookings], categoryId } });
  if (response.status !== 204) throw await apiError(response);
}

function requestsOf(groups: readonly Assignment[]): Assignment[] {
  return groups.flatMap(({ bookings, categoryId }) =>
    Array.from({ length: Math.ceil(bookings.length / maxAssignedBookings) }, (_, index) => ({
      bookings: bookings.slice(index * maxAssignedBookings, (index + 1) * maxAssignedBookings),
      categoryId,
    })),
  );
}

/**
 * Puts each group's bookings into its category: one assignment, or an undo
 * that restores several previous categories with one request per previous
 * value. Every request runs to its end (`Promise.allSettled`); a session-ending
 * reason is thrown first so the session handling takes over, else the first
 * failure. Spending and the transactions are read again either way, because
 * the other requests may have gone through.
 */
export function useAssignCategory() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (groups: readonly Assignment[]) => {
      const results = await Promise.allSettled(requestsOf(groups).map(({ bookings, categoryId }) => assign(bookings, categoryId)));
      const failures = results.flatMap((result) => (result.status === 'rejected' ? [result.reason as unknown] : []));
      const first = failures.find((error) => isSessionReason(reasonOf(error))) ?? failures[0];
      if (first !== undefined) throw first;
    },
    onSettled: () => readAgain(queryClient, movedRoots),
  });
}
